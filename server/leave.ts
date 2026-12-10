import { audit, type Db, type Employee } from './database.js';
import { dateInZone, datesBetween, weekday } from './dates.js';
import { HttpError } from './errors.js';
import { approvers, employeeById, notify, requireApprover } from './workflow-common.js';

export const leaveTypes = ['ANNUAL', 'SICK', 'CASUAL', 'WFH'] as const;
export type LeaveType = typeof leaveTypes[number];
export interface Policy {
  id: number; department_id: number | null; calendar_id: number; weekdays: string; configured: number;
}
export interface LeaveRequest {
  id: number; employee_id: number; type: LeaveType; start_date: string; end_date: string;
  portion: 'FULL' | 'AM' | 'PM'; reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCEL_PENDING' | 'CANCELLED';
  created_at: string; approval_due_at: string; decision_comment: string | null;
}
interface Day { date: string; year: number; units: number; slot: number }
export interface RequestInput {
  type: LeaveType; start_date: string; end_date: string; portion: 'FULL' | 'AM' | 'PM'; reason: string;
}

export function effectivePolicy(db: Db, employee: Employee): Policy {
  return (employee.department_id && db.prepare('SELECT * FROM policies WHERE department_id=?').get(employee.department_id) ||
    db.prepare('SELECT * FROM policies WHERE department_id IS NULL').get()) as Policy;
}
export function isWorkingDay(db: Db, policy: Policy, date: string) {
  return (JSON.parse(policy.weekdays) as number[]).includes(weekday(date)) &&
    !db.prepare('SELECT id FROM holidays WHERE calendar_id=? AND date=?').get(policy.calendar_id, date);
}
function policyAllowance(db: Db, policy: Policy, type: LeaveType) {
  return (db.prepare('SELECT days FROM policy_allowances WHERE policy_id=? AND type=?').get(policy.id, type) as { days: number } | undefined)?.days ?? 0;
}
export function ensureAccount(db: Db, employee: Employee, year: number, type: LeaveType) {
  const policy = effectivePolicy(db, employee);
  if (!policy.configured) throw new HttpError(409, 'HR must configure the applicable leave policy before requests or adjustments.');
  db.prepare('INSERT OR IGNORE INTO leave_accounts(employee_id,year,type,allocation) VALUES (?,?,?,?)')
    .run(employee.id, year, type, policyAllowance(db, policy, type));
}
export function balance(db: Db, employee: Employee, year: number, type: LeaveType) {
  const policy = effectivePolicy(db, employee);
  const account = db.prepare('SELECT allocation FROM leave_accounts WHERE employee_id=? AND year=? AND type=?').get(employee.id, year, type) as { allocation: number } | undefined;
  const allocation = account?.allocation ?? policyAllowance(db, policy, type);
  const adjustments = (db.prepare('SELECT COALESCE(SUM(days),0) total FROM balance_adjustments WHERE employee_id=? AND year=? AND type=?').get(employee.id, year, type) as { total: number }).total;
  const usage = db.prepare(`SELECT COALESCE(SUM(CASE WHEN r.status IN ('APPROVED','CANCEL_PENDING') THEN d.units ELSE 0 END),0) approved,
    COALESCE(SUM(CASE WHEN r.status='PENDING' THEN d.units ELSE 0 END),0) pending
    FROM requests r JOIN request_days d ON d.request_id=r.id WHERE r.employee_id=? AND r.type=? AND d.year=?`).get(employee.id, type, year) as { approved: number; pending: number };
  return { type, year, allocation, adjustments, ...usage, available: allocation + adjustments - usage.approved - usage.pending, configured: Boolean(policy.configured), allocation_frozen: Boolean(account) };
}
export function getRequest(db: Db, id: number): LeaveRequest {
  const row = db.prepare('SELECT * FROM requests WHERE id=?').get(id) as LeaveRequest | undefined;
  if (!row) throw new HttpError(404, 'Request not found.');
  return row;
}
export function requestDays(db: Db, id: number) {
  return db.prepare('SELECT date,year,units,slot FROM request_days WHERE request_id=? ORDER BY date').all(id) as Day[];
}
function tellApprovers(db: Db, employee: Employee, request: LeaveRequest, message: string) {
  for (const person of approvers(db, employee)) notify(db, person.id, message, requestEmail(message, request));
}
function requestEmail(message: string, request: LeaveRequest) {
  return { subject: `Leave Management: ${request.type} request #${request.id}`,
    text: `${message}\n\nType: ${request.type}\nDates: ${request.start_date} to ${request.end_date}\nPortion: ${request.portion}` };
}
function notifyDecision(db: Db, request: LeaveRequest, actor: number | null, message: string, comment: string) {
  notify(db, request.employee_id, message, requestEmail(message, request));
  const employee = employeeById(db, request.employee_id);
  for (const manager of approvers(db, employee)) if (manager.id !== actor) notify(db, manager.id, `${employee.name}: ${message}`, requestEmail(`${employee.name}: ${message}`, request));
  if (getRequest(db, request.id).status === 'APPROVED' && request.type !== 'WFH') {
    const conflict = db.prepare(`SELECT s.id FROM shift_assignments s JOIN request_days d ON d.date=s.date
      WHERE d.request_id=? AND s.employee_id=? AND s.superseded_at IS NULL LIMIT 1`).get(request.id, employee.id);
    if (conflict) for (const manager of approvers(db, employee)) notify(db, manager.id, `Shift conflict: ${employee.name} has an assigned shift during approved leave request #${request.id}. Review the schedule.`);
  }
  audit(db, actor, actor === null ? 'REQUEST_AUTO_APPROVED' : 'REQUEST_DECIDED', 'requests', request.id, { status: getRequest(db, request.id).status, comment });
}

export function submitRequest(db: Db, employee: Employee, input: RequestInput, timezone: string, now = new Date()) {
  return db.transaction(() => {
    if (!employee.active) throw new HttpError(409, 'Account is inactive.');
    if (input.start_date < dateInZone(now, timezone)) throw new HttpError(400, 'Requests cannot start in the past.');
    const dates = datesBetween(input.start_date, input.end_date);
    if (input.portion !== 'FULL' && dates.length !== 1) throw new HttpError(400, 'Half-day requests must cover one date.');
    const policy = effectivePolicy(db, employee);
    if (!policy.configured) throw new HttpError(409, 'HR must configure your leave policy first.');
    const days: Day[] = dates.filter(date => isWorkingDay(db, policy, date)).map(date => ({ date, year: Number(date.slice(0, 4)), units: input.portion === 'FULL' ? 1 : 0.5, slot: input.portion === 'FULL' ? 3 : input.portion === 'AM' ? 1 : 2 }));
    if (!days.length) throw new HttpError(400, 'The selected range has no chargeable working days.');
    for (const day of days) {
      const overlap = db.prepare(`SELECT r.id FROM requests r JOIN request_days d ON d.request_id=r.id
        WHERE r.employee_id=? AND r.status IN ('PENDING','APPROVED','CANCEL_PENDING') AND d.date=? AND (d.slot & ?)<>0`).get(employee.id, day.date, day.slot);
      if (overlap) throw new HttpError(409, `A leave or WFH request already covers ${day.date} for this part of the day.`);
    }
    for (const year of new Set(days.map(d => d.year))) {
      ensureAccount(db, employee, year, input.type);
      const required = days.filter(d => d.year === year).reduce((sum, d) => sum + d.units, 0);
      if (balance(db, employee, year, input.type).available < required) throw new HttpError(409, `Insufficient ${input.type} balance for ${year}.`);
    }
    const id = Number(db.prepare(`INSERT INTO requests(employee_id,type,start_date,end_date,portion,reason,status,created_at,approval_due_at)
      VALUES (@employee_id,@type,@start_date,@end_date,@portion,@reason,'PENDING',@created_at,@approval_due_at)`).run({ ...input, employee_id: employee.id, created_at: now.toISOString(), approval_due_at: new Date(now.getTime() + 168 * 3600000).toISOString() }).lastInsertRowid);
    const insert = db.prepare('INSERT INTO request_days(request_id,date,year,units,slot) VALUES (@id,@date,@year,@units,@slot)');
    for (const day of days) insert.run({ id, ...day });
    const submitted = `${input.type} request #${id} submitted for ${input.start_date} to ${input.end_date}.`;
    notify(db, employee.id, submitted, requestEmail(submitted, getRequest(db, id)));
    tellApprovers(db, employee, getRequest(db, id), `${employee.name} submitted ${input.type} request #${id}; a decision is needed.`);
    audit(db, employee.id, 'REQUEST_SUBMITTED', 'requests', id, { ...input, days });
    return getRequest(db, id);
  })();
}
function validPending(db: Db, request: LeaveRequest) {
  const employee = employeeById(db, request.employee_id);
  const days = requestDays(db, request.id);
  return employee.active && days.length > 0 && [...new Set(days.map(d => d.year))].every(year => balance(db, employee, year, request.type).available >= 0);
}

export function decideRequest(db: Db, actor: Employee, id: number, decision: 'APPROVE' | 'REJECT', comment: string, timezone: string, now = new Date()) {
  return db.transaction(() => {
    const request = getRequest(db, id);
    const employee = employeeById(db, request.employee_id);
    requireApprover(db, actor, employee);
    if (decision === 'REJECT' && !comment.trim()) throw new HttpError(400, 'Rejection comments are required.');
    // Repeating the same final decision is a no-op; conflicting decisions cannot apply twice.
    if ((decision === 'APPROVE' && request.status === 'APPROVED') || (decision === 'REJECT' && request.status === 'REJECTED')) return request;
    if (request.status !== 'PENDING' && request.status !== 'CANCEL_PENDING') throw new HttpError(409, 'This request has already been decided.');
    let status: LeaveRequest['status'];
    if (request.status === 'CANCEL_PENDING') {
      if (request.start_date <= dateInZone(now, timezone)) throw new HttpError(409, 'This leave has started; HR must record a correction.');
      status = decision === 'APPROVE' ? 'CANCELLED' : 'APPROVED';
    } else {
      if (decision === 'APPROVE' && !validPending(db, request)) throw new HttpError(409, 'The request is no longer valid. Review the employee and balance.');
      status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    }
    db.prepare('UPDATE requests SET status=?,decided_at=?,decided_by=?,decision_comment=? WHERE id=? AND status=?').run(status, now.toISOString(), actor.id, comment, id, request.status);
    notifyDecision(db, request, actor.id, `Request #${id}: ${status.toLowerCase().replaceAll('_', ' ')}. ${comment}`.trim(), comment);
    return getRequest(db, id);
  })();
}
export function cancelRequest(db: Db, employee: Employee, id: number, reason: string, timezone: string, now = new Date()) {
  return db.transaction(() => {
    const request = getRequest(db, id);
    if (request.employee_id !== employee.id) throw new HttpError(403, 'You can only cancel your own requests.');
    if (request.status === 'CANCELLED' || request.status === 'CANCEL_PENDING') return request;
    if (request.status !== 'PENDING' && request.status !== 'APPROVED') throw new HttpError(409, 'This request cannot be cancelled.');
    if (request.status === 'APPROVED' && request.start_date <= dateInZone(now, timezone)) throw new HttpError(409, 'Started or completed leave requires an HR correction.');
    const status = request.status === 'PENDING' ? 'CANCELLED' : 'CANCEL_PENDING';
    db.prepare('UPDATE requests SET status=?,cancellation_reason=? WHERE id=?').run(status, reason, id);
    const message = status === 'CANCELLED' ? `Request #${id} cancelled; balance reservation released.` : `Cancellation for request #${id} is awaiting approval. Balance remains charged.`;
    notify(db, employee.id, message, requestEmail(message, request));
    tellApprovers(db, employee, request, `${employee.name}: request #${id} ${status === 'CANCELLED' ? 'cancelled' : 'needs cancellation approval'}.`);
    audit(db, employee.id, 'REQUEST_CANCELLATION', 'requests', id, { status, reason });
    return getRequest(db, id);
  })();
}
export function correctRequest(db: Db, actor: Employee, id: number, reason: string, now = new Date()) {
  return db.transaction(() => {
    if (actor.role !== 'HR') throw new HttpError(403, 'HR access is required.');
    const request = getRequest(db, id);
    if (actor.id === request.employee_id) throw new HttpError(403, 'Another HR user must correct your request.');
    if (request.status === 'CANCELLED') return request;
    if (!['APPROVED', 'CANCEL_PENDING'].includes(request.status)) throw new HttpError(409, 'Only approved leave can be corrected.');
    db.prepare("UPDATE requests SET status='CANCELLED',decided_at=?,decided_by=?,decision_comment=? WHERE id=?").run(now.toISOString(), actor.id, reason, id);
    notifyDecision(db, request, actor.id, `HR corrected request #${id}; its balance charge was returned. ${reason}`, reason);
    audit(db, actor.id, 'REQUEST_HR_CORRECTION', 'requests', id, { reason });
    return getRequest(db, id);
  })();
}
export function autoApprove(db: Db, now = new Date()) {
  return db.transaction(() => {
    const due = db.prepare("SELECT * FROM requests WHERE status='PENDING' AND type<>'WFH' AND approval_due_at<? ORDER BY id").all(now.toISOString()) as LeaveRequest[];
    let count = 0;
    for (const request of due) {
      if (!validPending(db, request)) continue;
      const result = db.prepare("UPDATE requests SET status='APPROVED',decided_at=?,decided_by=NULL,decision_comment='Automatically approved after more than 168 hours' WHERE id=? AND status='PENDING'").run(now.toISOString(), request.id);
      if (result.changes) { count++; notifyDecision(db, request, null, `Request #${request.id} automatically approved after more than 168 hours.`, '168-hour timeout'); }
    }
    return count;
  })();
}
