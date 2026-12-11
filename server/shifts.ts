import { audit, type Db, type Employee } from './database.js';
import { addDays, dateInZone, localInstant } from './dates.js';
import { HttpError } from './errors.js';
import { employeeById, notify } from './workflow-common.js';

export interface Shift {
  id: number; employee_id: number; template_id: number; date: string; name: string;
  start_at: string; end_at: string; previous_id: number | null; superseded_at: string | null;
}
export interface ShiftInput { employee_id: number; template_id: number; date: string; reason: string }
export function requireManageShift(actor: Employee, employee: Employee) {
  if (actor.role !== 'HR' && !(actor.role === 'MANAGER' && employee.manager_id === actor.id && employee.id !== actor.id)) throw new HttpError(403, 'Only HR or the employee’s reporting manager can assign shifts.');
}
export function saveShift(db: Db, actor: Employee, input: ShiftInput, timezone: string, previousId?: number, now = new Date()) {
  return db.transaction(() => {
    const employee = employeeById(db, input.employee_id);
    requireManageShift(actor, employee);
    if (!employee.active) throw new HttpError(409, 'Cannot assign shifts to inactive employees.');
    const template = db.prepare('SELECT * FROM shift_templates WHERE id=?').get(input.template_id) as { name: string; start_time: string; end_time: string } | undefined;
    if (!template) throw new HttpError(404, 'Shift template not found.');
    const previous = previousId ? db.prepare('SELECT * FROM shift_assignments WHERE id=?').get(previousId) as Shift | undefined : undefined;
    if (previousId && (!previous || previous.employee_id !== employee.id)) throw new HttpError(404, 'Shift assignment not found.');
    if (previous?.superseded_at) throw new HttpError(409, 'This shift version was already modified. Refresh the schedule.');
    const start = localInstant(input.date, template.start_time, timezone);
    const endDate = template.end_time <= template.start_time ? addDays(input.date, 1) : input.date;
    const end = localInstant(endDate, template.end_time, timezone);
    if (start <= now.toISOString() || (previous && previous.start_at <= now.toISOString())) throw new HttpError(409, 'Started shifts cannot be assigned or modified.');
    const conflict = db.prepare(`SELECT id FROM shift_assignments WHERE employee_id=? AND superseded_at IS NULL
      AND id<>? AND start_at<? AND end_at>?`).get(employee.id, previousId ?? 0, end, start);
    if (conflict) throw new HttpError(409, 'Shift conflict: this employee already has an overlapping assignment.');
    const leave = db.prepare(`SELECT r.id FROM requests r JOIN request_days d ON d.request_id=r.id
      WHERE r.employee_id=? AND r.type<>'WFH' AND r.status IN ('APPROVED','CANCEL_PENDING') AND d.date=?`).get(employee.id, input.date);
    if (leave) throw new HttpError(409, 'Shift conflict: approved leave covers this starting date.');
    if (previous) db.prepare('UPDATE shift_assignments SET superseded_at=? WHERE id=?').run(now.toISOString(), previous.id);
    const id = Number(db.prepare(`INSERT INTO shift_assignments(employee_id,template_id,date,name,start_at,end_at,previous_id,actor_id,reason,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(employee.id, input.template_id, input.date, template.name, start, end, previousId ?? null, actor.id, input.reason, now.toISOString()).lastInsertRowid);
    const message = `Shift ${previous ? 'modified' : 'assigned'}: ${template.name}, ${input.date}. ${input.reason}`;
    notify(db, employee.id, message, {
      subject: `Leave Management: shift ${previous ? 'modified' : 'assigned'}`,
      text: `${message}\nStart: ${input.date} ${template.start_time}\nEnd: ${endDate} ${template.end_time}\nTimezone: ${timezone}`,
    });
    audit(db, actor.id, previous ? 'SHIFT_MODIFIED' : 'SHIFT_ASSIGNED', 'shift_assignments', id, { ...input, previous_id: previousId ?? null, start_at: start, end_at: end });
    return db.prepare('SELECT * FROM shift_assignments WHERE id=?').get(id) as Shift;
  })();
}
export function clockDate(db: Db, employeeId: number, timezone: string, now: Date) {
  const current = db.prepare(`SELECT date FROM shift_assignments WHERE employee_id=? AND superseded_at IS NULL
    AND start_at<=? AND end_at>? ORDER BY start_at DESC LIMIT 1`).get(employeeId, now.toISOString(), now.toISOString()) as { date: string } | undefined;
  return current?.date ?? dateInZone(now, timezone);
}
