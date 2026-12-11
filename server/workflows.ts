import { Router, type Response } from 'express';
import { z } from 'zod';
import { audit, type Db, type Employee } from './database.js';
import type { Config } from './config.js';
import { HttpError } from './errors.js';
import { addDays, dateInZone, dateSchema, datesBetween, timeSchema } from './dates.js';
import { balance, cancelRequest, correctRequest, decideRequest, effectivePolicy, ensureAccount, getRequest, leaveTypes, requestDays, submitRequest, type Policy } from './leave.js';
import { approvers, employeeById, notify, requireSee, scopeEmployees } from './workflow-common.js';
import { attendanceRows, clockIn, clockOut, missingDates } from './attendance.js';
import { saveShift } from './shifts.js';
import { monthlyReport, reportsCsv } from './reports.js';

const id = z.coerce.number().int().positive();
const year = z.coerce.number().int().min(2000).max(2100);
const reason = z.string().trim().min(1).max(1000);
const halfUnits = z.number().min(0).max(1000).refine(n => Number.isInteger(n * 2), 'Use increments of 0.5.');
const shiftBody = z.object({ employee_id: id, template_id: id, date: dateSchema, reason }).strict();
const requestBody = z.object({ type: z.enum(leaveTypes), start_date: dateSchema, end_date: dateSchema, portion: z.enum(['FULL', 'AM', 'PM']), reason }).strict();

export function workflowRouter(db: Db, config: Config) {
  const router = Router();
  const user = (res: Response) => (res.locals.identity as { user: Employee }).user;
  const hr = (res: Response) => { const actor = user(res); if (actor.role !== 'HR') throw new HttpError(403, 'HR access is required.'); return actor; };
  function notifyAffected(actorId: number, message: string, matches: (employee: Employee) => boolean) {
    const people = db.prepare('SELECT * FROM employees WHERE active=1 AND id<>?').all(actorId) as Employee[];
    for (const person of people) if (matches(person)) {
      notify(db, person.id, message, { subject: 'Leave Management: policy or holiday update', text: message });
    }
  }
  function target(res: Response, value: unknown) {
    const person = employeeById(db, value === undefined ? user(res).id : id.parse(value));
    requireSee(user(res), person); return person;
  }
  function range(query: { start?: unknown; end?: unknown }, days = 30) {
    const today = dateInZone(new Date(), config.timezone);
    const start = dateSchema.parse(query.start ?? addDays(today, -days));
    const end = dateSchema.parse(query.end ?? addDays(today, days));
    datesBetween(start, end);
    return { start, end };
  }
  router.get('/configuration', (_req, res) => {
    const policies = db.prepare('SELECT * FROM policies ORDER BY department_id').all() as Policy[];
    res.json({
      types: db.prepare('SELECT * FROM leave_types').all(),
      policies: policies.map(policy => ({ ...policy, weekdays: JSON.parse(policy.weekdays), allowances: Object.fromEntries((db.prepare('SELECT type,days FROM policy_allowances WHERE policy_id=?').all(policy.id) as { type: string; days: number }[]).map(a => [a.type, a.days])) })),
      effective_policy_id: effectivePolicy(db, user(res)).id,
      calendars: db.prepare('SELECT * FROM holiday_calendars ORDER BY name').all(),
      holidays: db.prepare('SELECT * FROM holidays ORDER BY date').all(),
      templates: db.prepare('SELECT * FROM shift_templates ORDER BY name').all(),
      today: dateInZone(new Date(), config.timezone),
    });
  });
  router.get('/leave/balances', (req, res) => {
    const employee = target(res, req.query.employee_id);
    const selectedYear = year.parse(req.query.year ?? dateInZone(new Date(), config.timezone).slice(0, 4));
    res.json(leaveTypes.map(type => balance(db, employee, selectedYear, type)));
  });
  router.get('/leave/adjustments', (req, res) => {
    const employee = target(res, req.query.employee_id);
    res.json(db.prepare(`SELECT b.*, e.name actor_name FROM balance_adjustments b JOIN employees e ON e.id=b.actor_id
      WHERE b.employee_id=? ORDER BY b.id DESC`).all(employee.id));
  });
  router.get('/leave/requests', (req, res) => {
    const actor = user(res);
    const employees = req.query.employee_id === undefined ? scopeEmployees(db, actor) : [target(res, req.query.employee_id)];
    const records = employees.flatMap(employee => (db.prepare('SELECT * FROM requests WHERE employee_id=? ORDER BY id DESC').all(employee.id) as ReturnType<typeof getRequest>[])
      .map(request => ({ ...request, employee_name: employee.name, employee_code: employee.code, days: requestDays(db, request.id),
        can_decide: ['PENDING', 'CANCEL_PENDING'].includes(request.status) && actor.id !== employee.id && approvers(db, employee).some(a => a.id === actor.id) })));
    res.json(records.sort((a, b) => b.id - a.id));
  });
  router.post('/leave/requests', (req, res) => res.status(201).json(submitRequest(db, user(res), requestBody.parse(req.body), config.timezone)));
  router.post('/leave/requests/:id/decision', (req, res) => {
    const body = z.object({ decision: z.enum(['APPROVE', 'REJECT']), comment: z.string().trim().max(1000).default('') }).strict().parse(req.body);
    res.json(decideRequest(db, user(res), id.parse(req.params.id), body.decision, body.comment, config.timezone));
  });
  router.post('/leave/requests/:id/cancel', (req, res) => {
    const body = z.object({ reason }).strict().parse(req.body);
    res.json(cancelRequest(db, user(res), id.parse(req.params.id), body.reason, config.timezone));
  });
  router.post('/admin/requests/:id/correct', (req, res) => {
    const body = z.object({ reason }).strict().parse(req.body);
    res.json(correctRequest(db, hr(res), id.parse(req.params.id), body.reason));
  });
  router.post('/admin/policies', (req, res) => {
    const actor = hr(res);
    const body = z.object({ department_id: id.nullable(), calendar_id: id,
      weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length, 'Weekdays must be unique.'),
      allowances: z.object({ ANNUAL: halfUnits, SICK: halfUnits, CASUAL: halfUnits, WFH: halfUnits }).strict(),
    }).strict().parse(req.body);
    const policyId = db.transaction(() => {
      if (body.department_id && !db.prepare('SELECT id FROM departments WHERE id=?').get(body.department_id)) throw new HttpError(400, 'Department not found.');
      if (!db.prepare('SELECT id FROM holiday_calendars WHERE id=?').get(body.calendar_id)) throw new HttpError(400, 'Holiday calendar not found.');
      const existing = db.prepare('SELECT * FROM policies WHERE department_id IS ?').get(body.department_id) as Policy | undefined;
      const allowances = existing ? Object.fromEntries((db.prepare('SELECT type,days FROM policy_allowances WHERE policy_id=?').all(existing.id) as { type: string; days: number }[]).map(row => [row.type, row.days])) : {};
      const changed = !existing?.configured || existing.calendar_id !== body.calendar_id ||
        JSON.stringify((JSON.parse(existing.weekdays) as number[]).sort()) !== JSON.stringify([...body.weekdays].sort()) ||
        leaveTypes.some(type => allowances[type] !== body.allowances[type]);
      const policyId = existing?.id ?? Number(db.prepare('INSERT INTO policies(department_id,calendar_id) VALUES (?,?)').run(body.department_id, body.calendar_id).lastInsertRowid);
      db.prepare('UPDATE policies SET calendar_id=?,weekdays=?,configured=1 WHERE id=?').run(body.calendar_id, JSON.stringify(body.weekdays), policyId);
      const put = db.prepare('INSERT INTO policy_allowances(policy_id,type,days) VALUES (?,?,?) ON CONFLICT(policy_id,type) DO UPDATE SET days=excluded.days');
      for (const type of leaveTypes) put.run(policyId, type, body.allowances[type]);
      audit(db, actor.id, 'POLICY_SAVED', 'policies', policyId, body);
      if (changed) notifyAffected(actor.id, 'HR updated your applicable leave policy, working days, or allowances. Review your leave balances and contact HR for policy details. Existing annual allocations remain unchanged unless HR adjusts them.',
        employee => effectivePolicy(db, employee).id === policyId);
      return policyId;
    })();
    res.json({ id: policyId });
  });
  router.delete('/admin/policies/:id', (req, res) => {
    const actor = hr(res), policyId = id.parse(req.params.id);
    db.transaction(() => {
      const policy = db.prepare('SELECT * FROM policies WHERE id=?').get(policyId) as Policy | undefined;
      if (!policy) throw new HttpError(404, 'Policy not found.');
      if (!policy.department_id) throw new HttpError(409, 'The company default policy cannot be removed.');
      db.prepare('DELETE FROM policy_allowances WHERE policy_id=?').run(policyId);
      db.prepare('DELETE FROM policies WHERE id=?').run(policyId);
      audit(db, actor.id, 'POLICY_REMOVED', 'policies', policyId, policy);
      notifyAffected(actor.id, 'HR removed your department leave policy override. The company policy now applies. Review your leave settings in the application.', employee => employee.department_id === policy.department_id);
    })();
    res.json({ ok: true });
  });
  router.post('/admin/calendars', (req, res) => {
    const actor = hr(res), body = z.object({ name: z.string().trim().min(1).max(100) }).strict().parse(req.body);
    const calendarId = db.transaction(() => {
      const calendarId = Number(db.prepare('INSERT INTO holiday_calendars(name) VALUES (?)').run(body.name).lastInsertRowid);
      audit(db, actor.id, 'CALENDAR_CREATED', 'holiday_calendars', calendarId, body); return calendarId;
    })();
    res.status(201).json({ id: calendarId });
  });
  router.post('/admin/holidays', (req, res) => {
    const actor = hr(res), body = z.object({ calendar_id: id, date: dateSchema, name: z.string().trim().min(1).max(120) }).strict().parse(req.body);
    const holidayId = db.transaction(() => {
      const holidayId = Number(db.prepare('INSERT INTO holidays(calendar_id,date,name) VALUES (@calendar_id,@date,@name)').run(body).lastInsertRowid);
      audit(db, actor.id, 'HOLIDAY_CREATED', 'holidays', holidayId, body);
      notifyAffected(actor.id, `HR added a holiday to your calendar: ${body.name}, ${body.date}.`, employee => effectivePolicy(db, employee).calendar_id === body.calendar_id);
      return holidayId;
    })();
    res.status(201).json({ id: holidayId });
  });
  router.delete('/admin/holidays/:id', (req, res) => {
    const actor = hr(res), holidayId = id.parse(req.params.id);
    db.transaction(() => {
      const old = db.prepare('SELECT * FROM holidays WHERE id=?').get(holidayId) as { calendar_id: number; date: string; name: string } | undefined;
      if (!old) throw new HttpError(404, 'Holiday not found.');
      db.prepare('DELETE FROM holidays WHERE id=?').run(holidayId);
      audit(db, actor.id, 'HOLIDAY_REMOVED', 'holidays', holidayId, old);
      notifyAffected(actor.id, `HR removed a holiday from your calendar: ${old.name}, ${old.date}.`, employee => effectivePolicy(db, employee).calendar_id === old.calendar_id);
    })();
    res.json({ ok: true });
  });
  router.post('/admin/balance-adjustments', (req, res) => {
    const actor = hr(res), body = z.object({ employee_id: id, year, type: z.enum(leaveTypes), days: z.number().min(-1000).max(1000).refine(n => n !== 0 && Number.isInteger(n * 2), 'Use a nonzero increment of 0.5.'), reason }).strict().parse(req.body);
    db.transaction(() => {
      const employee = employeeById(db, body.employee_id);
      ensureAccount(db, employee, body.year, body.type);
      const adjustmentId = Number(db.prepare('INSERT INTO balance_adjustments(employee_id,year,type,days,reason,actor_id,created_at) VALUES (@employee_id,@year,@type,@days,@reason,@actor_id,@created_at)').run({ ...body, actor_id: actor.id, created_at: new Date().toISOString() }).lastInsertRowid);
      if (balance(db, employee, body.year, body.type).available < 0) throw new HttpError(409, 'Adjustment would make available balance negative.');
      audit(db, actor.id, 'BALANCE_ADJUSTED', 'balance_adjustments', adjustmentId, body);
      notify(db, employee.id, `${body.type} balance for ${body.year} adjusted by ${body.days} days: ${body.reason}`);
    })();
    res.status(201).json({ ok: true });
  });
  router.post('/shifts/templates', (req, res) => {
    const actor = user(res);
    if (actor.role === 'EMPLOYEE') throw new HttpError(403, 'Manager or HR access is required.');
    const body = z.object({ name: z.string().trim().min(1).max(100), start_time: timeSchema, end_time: timeSchema }).strict().parse(req.body);
    if (body.start_time === body.end_time) throw new HttpError(400, 'A shift must be shorter than 24 hours.');
    const templateId = db.transaction(() => {
      const templateId = Number(db.prepare('INSERT INTO shift_templates(name,start_time,end_time) VALUES (@name,@start_time,@end_time)').run(body).lastInsertRowid);
      audit(db, actor.id, 'SHIFT_TEMPLATE_CREATED', 'shift_templates', templateId, body); return templateId;
    })();
    res.status(201).json({ id: templateId });
  });
  router.get('/shifts', (req, res) => {
    const actor = user(res), { start, end } = range(req.query);
    const people = req.query.employee_id === undefined ? scopeEmployees(db, actor) : [target(res, req.query.employee_id)];
    const history = z.enum(['true', 'false']).parse(req.query.history ?? 'false') === 'true';
    res.json(people.flatMap(employee => db.prepare(`SELECT s.*, ? employee_name FROM shift_assignments s WHERE employee_id=? AND date BETWEEN ? AND ?
      ${history ? '' : 'AND superseded_at IS NULL'} ORDER BY date,start_at,id`).all(employee.name, employee.id, start, end)).sort((a, b) => (a as { start_at: string }).start_at.localeCompare((b as { start_at: string }).start_at)));
  });
  function assign(res: Response, body: z.infer<typeof shiftBody>, previous?: number) {
    try { return saveShift(db, user(res), body, config.timezone, previous); }
    catch (error) {
      if (error instanceof HttpError && error.status === 409 && error.message.startsWith('Shift conflict:')) notify(db, user(res).id, `${error.message} Employee #${body.employee_id}, ${body.date}.`);
      throw error;
    }
  }
  router.post('/shifts', (req, res) => res.status(201).json(assign(res, shiftBody.parse(req.body))));
  router.put('/shifts/:id', (req, res) => res.json(assign(res, shiftBody.parse(req.body), id.parse(req.params.id))));
  router.get('/attendance', (req, res) => {
    const employee = target(res, req.query.employee_id), { start, end } = range(req.query);
    const open = db.prepare(`SELECT c.*,a.date FROM clock_events c JOIN attendance a ON a.id=c.attendance_id
      WHERE c.employee_id=? AND c.clock_out IS NULL`).get(employee.id) ?? null;
    res.json({ rows: attendanceRows(db, employee.id, start, end), open, missing: missingDates(db, employee, start, end, config.timezone) });
  });
  router.post('/attendance/clock-in', (req, res) => {
    const body = z.object({ location: z.enum(['OFFICE', 'HOME']) }).strict().parse(req.body);
    res.json(clockIn(db, user(res), body.location, config.timezone));
  });
  router.post('/attendance/clock-out', (_req, res) => res.json(clockOut(db, user(res))));
  const monthSchema = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/);
  function reports(res: Response, query: { month?: unknown; employee_id?: unknown }) {
    const month = monthSchema.parse(query.month ?? dateInZone(new Date(), config.timezone).slice(0, 7));
    const people = query.employee_id === undefined ? scopeEmployees(db, user(res)) : [target(res, query.employee_id)];
    return { month, rows: people.map(employee => monthlyReport(db, employee, month, config.timezone)) };
  }
  router.get('/reports/monthly', (req, res) => res.json(reports(res, req.query)));
  router.get('/reports/monthly.csv', (req, res) => {
    const report = reports(res, req.query);
    res.type('text/csv').attachment(`leave-management-${report.month}.csv`).send(reportsCsv(report.rows));
  });
  return router;
}
