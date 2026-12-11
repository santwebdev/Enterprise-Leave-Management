import type { Db, Employee } from './database.js';
import { HttpError } from './errors.js';
import { dateInZone } from './dates.js';
import { queueEmail, type EmailContent } from './email.js';

export function employeeById(db: Db, id: number): Employee {
  const employee = db.prepare('SELECT * FROM employees WHERE id=?').get(id) as Employee | undefined;
  if (!employee) throw new HttpError(404, 'Employee not found.');
  return employee;
}
export function canSee(actor: Employee, employee: Employee) {
  return actor.role === 'HR' || actor.id === employee.id || (actor.role === 'MANAGER' && employee.manager_id === actor.id);
}
export function requireSee(actor: Employee, employee: Employee) {
  if (!canSee(actor, employee)) throw new HttpError(403, 'You cannot access this employee’s records.');
}
export function eligibleManager(db: Db, employee: Employee): Employee | undefined {
  if (!employee.manager_id || employee.manager_id === employee.id) return;
  const manager = employeeById(db, employee.manager_id);
  if (manager.active && ['MANAGER', 'HR'].includes(manager.role)) return manager;
}
export function approvers(db: Db, employee: Employee): Employee[] {
  const manager = eligibleManager(db, employee);
  if (manager) return [manager];
  return db.prepare("SELECT * FROM employees WHERE active=1 AND role='HR' AND id<>?").all(employee.id) as Employee[];
}
export function requireApprover(db: Db, actor: Employee, employee: Employee) {
  if (actor.id === employee.id || !approvers(db, employee).some(a => a.id === actor.id)) throw new HttpError(403, 'Only the assigned manager or eligible HR fallback can decide this request. Self-approval is blocked.');
}
export function notify(db: Db, employeeId: number, message: string, email?: EmailContent | false) {
  db.transaction(() => {
    const result = db.prepare('INSERT INTO notifications(employee_id,message) VALUES (?,?)').run(employeeId, message);
    if (email !== false) queueEmail(db, Number(result.lastInsertRowid), email ?? {
      subject: 'Leave Management: notification', text: message,
    });
  })();
}
export function scopeEmployees(db: Db, actor: Employee) {
  const sql = 'SELECT * FROM employees';
  if (actor.role === 'HR') return db.prepare(sql + ' ORDER BY name').all() as Employee[];
  if (actor.role === 'MANAGER') return db.prepare(sql + ' WHERE id=? OR manager_id=? ORDER BY name').all(actor.id, actor.id) as Employee[];
  return [actor];
}

// Account status changes already have an audit trail. Reuse it so reactivation
// does not create missing-attendance exceptions for an inactive period.
export function employmentCalendar(db: Db, employee: Employee, timezone: string) {
  const joined = dateInZone(new Date(employee.created_at), timezone);
  const changes = (db.prepare(`SELECT details,created_at FROM audit_logs WHERE entity='employees' AND entity_id=?
    AND action='EMPLOYEE_UPDATED' AND json_type(details,'$.active') IN ('true','false') ORDER BY id DESC`).all(employee.id) as { details: string; created_at: string }[])
    .map(row => ({ active: Boolean(JSON.parse(row.details).active), date: dateInZone(new Date(row.created_at), timezone) }));
  return (date: string) => date >= joined && (changes.find(change => change.date <= date)?.active ?? true);
}
