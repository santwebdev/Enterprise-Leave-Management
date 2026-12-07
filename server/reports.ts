import type { Db, Employee } from './database.js';
import { datesBetween } from './dates.js';
import { approvedUnits, attendanceRows, missingDates } from './attendance.js';
import { effectivePolicy, isWorkingDay } from './leave.js';
import { employmentCalendar } from './workflow-common.js';

export function monthlyReport(db: Db, employee: Employee, month: string, timezone: string, now = new Date()) {
  const start = month + '-01';
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const policy = effectivePolicy(db, employee);
  const employed = employmentCalendar(db, employee, timezone);
  const attendance = attendanceRows(db, employee.id, start, end, now);
  const missing = missingDates(db, employee, start, end, timezone, now);
  const days = datesBetween(start, end).map(date => {
    const row = attendance.find(a => a.date === date);
    return { date, working_day: employed(date) && isWorkingDay(db, policy, date), minutes: row?.minutes ?? 0,
      location: row?.location ?? '', home_status: row?.home_status ?? '',
      leave_days: approvedUnits(db, employee.id, date, false), wfh_days: approvedUnits(db, employee.id, date, true),
      missing: missing.includes(date), open: row?.open ?? false };
  });
  return { employee_id: employee.id, code: employee.code, name: employee.name, month,
    working_days: days.filter(d => d.working_day).length,
    attended_days: attendance.filter(a => a.events.length > 0).length,
    minutes: attendance.reduce((sum, a) => sum + a.minutes, 0),
    approved_leave_days: days.reduce((sum, d) => sum + d.leave_days, 0),
    approved_wfh_days: days.reduce((sum, d) => sum + d.wfh_days, 0),
    missing_days: missing.length, open_sessions: attendance.filter(a => a.open).length, days };
}
export function csvCell(value: unknown) {
  let text = String(value ?? '');
  // Prevent spreadsheet formulas in employee-supplied names and codes.
  if (/^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function reportsCsv(rows: ReturnType<typeof monthlyReport>[]) {
  const columns = ['code', 'name', 'month', 'working_days', 'attended_days', 'minutes', 'approved_leave_days', 'approved_wfh_days', 'missing_days', 'open_sessions'] as const;
  return '\uFEFF' + [columns.map(csvCell).join(','), ...rows.map(row => columns.map(c => csvCell(row[c])).join(','))].join('\r\n') + '\r\n';
}
