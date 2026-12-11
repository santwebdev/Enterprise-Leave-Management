import { audit, type Db, type Employee } from './database.js';
import { addDays, dateInZone, datesBetween } from './dates.js';
import { HttpError } from './errors.js';
import { effectivePolicy, isWorkingDay } from './leave.js';
import { clockDate } from './shifts.js';
import { approvers, employmentCalendar, notify } from './workflow-common.js';

interface ClockEvent { id: number; attendance_id: number; employee_id: number; location: 'OFFICE' | 'HOME'; clock_in: string; clock_out: string | null }
interface Attendance { id: number; employee_id: number; date: string; location: 'OFFICE' | 'HOME' }
export function homeStatus(db: Db, employeeId: number, date: string) {
  const rows = db.prepare(`SELECT r.status FROM requests r JOIN request_days d ON d.request_id=r.id
    WHERE r.employee_id=? AND r.type='WFH' AND d.date=? ORDER BY r.id DESC`).all(employeeId, date) as { status: string }[];
  if (rows.some(r => r.status === 'PENDING')) return 'PENDING';
  if (rows.some(r => ['APPROVED', 'CANCEL_PENDING'].includes(r.status))) return 'APPROVED';
  return rows.length ? 'REJECTED_OR_CANCELLED' : 'NOT_REQUESTED';
}
export function clockIn(db: Db, employee: Employee, location: 'OFFICE' | 'HOME', timezone: string, now = new Date()) {
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM clock_events WHERE employee_id=? AND clock_out IS NULL').get(employee.id) as ClockEvent | undefined;
    if (existing) {
      if (existing.location !== location) throw new HttpError(409, 'Clock out before changing your work location.');
      return existing;
    }
    const date = clockDate(db, employee.id, timezone, now);
    if (location === 'HOME' && !['PENDING', 'APPROVED'].includes(homeStatus(db, employee.id, date))) {
      throw new HttpError(409, 'Submit a WFH request for this date before clocking in from Home. Home remains pending until approval.');
    }
    const leave = db.prepare(`SELECT COALESCE(SUM(d.units),0) units FROM requests r JOIN request_days d ON d.request_id=r.id
      WHERE r.employee_id=? AND r.type<>'WFH' AND r.status IN ('APPROVED','CANCEL_PENDING') AND d.date=?`).get(employee.id, date) as { units: number };
    if (leave.units >= 1) throw new HttpError(409, 'You have approved full-day leave. Ask HR to correct it before clocking in.');
    const attendance = db.prepare('SELECT * FROM attendance WHERE employee_id=? AND date=?').get(employee.id, date) as Attendance | undefined;
    const attendanceId = attendance?.id ?? Number(db.prepare('INSERT INTO attendance(employee_id,date,location) VALUES (?,?,?)').run(employee.id, date, location).lastInsertRowid);
    const id = Number(db.prepare('INSERT INTO clock_events(attendance_id,employee_id,location,clock_in) VALUES (?,?,?,?)').run(attendanceId, employee.id, location, now.toISOString()).lastInsertRowid);
    audit(db, employee.id, 'CLOCK_IN', 'clock_events', id, { location, date });
    return db.prepare('SELECT * FROM clock_events WHERE id=?').get(id) as ClockEvent;
  })();
}
export function clockOut(db: Db, employee: Employee, now = new Date()) {
  return db.transaction(() => {
    const event = db.prepare('SELECT * FROM clock_events WHERE employee_id=? AND clock_out IS NULL').get(employee.id) as ClockEvent | undefined;
    if (!event) return { ok: true, already_clocked_out: true };
    if (now.toISOString() < event.clock_in) throw new HttpError(409, 'Clock-out cannot precede clock-in.');
    db.prepare('UPDATE clock_events SET clock_out=? WHERE id=? AND clock_out IS NULL').run(now.toISOString(), event.id);
    audit(db, employee.id, 'CLOCK_OUT', 'clock_events', event.id);
    return { ...event, clock_out: now.toISOString() };
  })();
}
export function attendanceRows(db: Db, employeeId: number, start: string, end: string, now = new Date()) {
  const rows = db.prepare('SELECT * FROM attendance WHERE employee_id=? AND date BETWEEN ? AND ? ORDER BY date DESC').all(employeeId, start, end) as Attendance[];
  return rows.map(row => {
    const events = db.prepare('SELECT * FROM clock_events WHERE attendance_id=? ORDER BY clock_in').all(row.id) as ClockEvent[];
    const minutes = events.reduce((sum, event) => sum + Math.max(0, (Date.parse(event.clock_out ?? now.toISOString()) - Date.parse(event.clock_in)) / 60000), 0);
    return { ...row, location: [...new Set(events.map(e => e.location))].join(' / ') || row.location, events, minutes: Math.round(minutes), home_status: events.some(e => e.location === 'HOME') ? homeStatus(db, employeeId, row.date) : null, open: events.some(e => !e.clock_out) };
  });
}
export function approvedUnits(db: Db, employeeId: number, date: string, wfh: boolean) {
  return (db.prepare(`SELECT COALESCE(SUM(d.units),0) total FROM requests r JOIN request_days d ON d.request_id=r.id
    WHERE r.employee_id=? AND d.date=? AND r.status IN ('APPROVED','CANCEL_PENDING') AND r.type ${wfh ? '=' : '<>'} 'WFH'`).get(employeeId, date) as { total: number }).total;
}
export function missingDates(db: Db, employee: Employee, start: string, end: string, timezone: string, now = new Date()) {
  const policy = effectivePolicy(db, employee);
  const today = dateInZone(now, timezone);
  const employed = employmentCalendar(db, employee, timezone);
  return datesBetween(start, end).filter(date => {
    if (!employed(date) || date > today) return false;
    const shift = db.prepare('SELECT MAX(end_at) end_at FROM shift_assignments WHERE employee_id=? AND date=? AND superseded_at IS NULL').get(employee.id, date) as { end_at: string | null };
    if (shift.end_at ? Date.parse(shift.end_at) + 3600000 > now.getTime() : date >= today) return false;
    if (!isWorkingDay(db, policy, date) || approvedUnits(db, employee.id, date, false) >= 1) return false;
    return !db.prepare('SELECT a.id FROM attendance a JOIN clock_events c ON c.attendance_id=a.id WHERE a.employee_id=? AND a.date=?').get(employee.id, date);
  });
}
export function runAttendanceAlerts(db: Db, timezone: string, now = new Date()) {
  return db.transaction(() => {
    const today = dateInZone(now, timezone);
    const people = db.prepare('SELECT * FROM employees WHERE active=1').all() as Employee[];
    const progress = db.prepare('SELECT checked_through FROM attendance_alert_progress WHERE employee_id=?');
    const checkpoint = db.prepare(`INSERT INTO attendance_alert_progress(employee_id,checked_through) VALUES (?,?)
      ON CONFLICT(employee_id) DO UPDATE SET checked_through=excluded.checked_through`);
    let count = 0;
    for (const person of people) {
      const joined = dateInZone(new Date(person.created_at), timezone);
      const previous = progress.get(person.id) as { checked_through: string } | undefined;
      // First run backfills from account creation; later runs cover every unchecked day.
      // Revisit recent dates for overnight grace periods and leave/calendar corrections.
      const next = previous ? addDays(previous.checked_through, 1) : joined;
      let start = previous && next > addDays(today, -31) ? addDays(today, -31) : next;
      if (start < joined) start = joined;
      while (start <= today) {
        const limit = addDays(start, 366);
        const end = limit < today ? limit : today;
        for (const date of missingDates(db, person, start, end, timezone, now)) {
          const result = db.prepare("INSERT OR IGNORE INTO exception_alerts(employee_id,date,kind) VALUES (?,?,'MISSING')").run(person.id, date);
          if (!result.changes) continue;
          count++;
          // Keep older catch-up records in-app, without emailing years of history.
          const employeeMessage = `Missing attendance for ${date}. Contact your reporting manager if this is incorrect.`;
          const recent = date >= addDays(today, -1);
          notify(db, person.id, employeeMessage, recent ? { subject: 'Leave Management: missing attendance', text: employeeMessage } : false);
          for (const manager of approvers(db, person)) {
            const message = `${person.name}: missing attendance for ${date}.`;
            notify(db, manager.id, message, recent ? { subject: 'Leave Management: missing attendance', text: message } : false);
          }
        }
        start = addDays(end, 1);
      }
      // Progress and notifications commit together, so interrupted runs are safe to retry.
      const yesterday = addDays(today, -1);
      if (yesterday >= joined) checkpoint.run(person.id, yesterday);
      const open = db.prepare('SELECT clock_in FROM clock_events WHERE employee_id=? AND clock_out IS NULL').get(person.id) as { clock_in: string } | undefined;
      if (open && now.getTime() - Date.parse(open.clock_in) > 18 * 3600000) {
        const date = dateInZone(new Date(open.clock_in), timezone);
        if (db.prepare("INSERT OR IGNORE INTO exception_alerts(employee_id,date,kind) VALUES (?,?,'OPEN_CLOCK')").run(person.id, date).changes) {
          notify(db, person.id, 'Your clock session has been open for more than 18 hours. Please clock out.');
          for (const manager of approvers(db, person)) notify(db, manager.id, `${person.name} has an open clock session for more than 18 hours.`);
        }
      }
    }
    return count;
  })();
}
