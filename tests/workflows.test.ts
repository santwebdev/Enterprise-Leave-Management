import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { openDatabase, type Db } from '../server/database.js';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { hashPassword } from '../server/security.js';
import { autoApprove, balance, cancelRequest, correctRequest, decideRequest, effectivePolicy, getRequest, requestDays, submitRequest, type RequestInput } from '../server/leave.js';
import { approvers, employeeById } from '../server/workflow-common.js';
import { clockIn, clockOut, attendanceRows, homeStatus, missingDates, runAttendanceAlerts } from '../server/attendance.js';
import { saveShift } from '../server/shifts.js';
import { monthlyReport, reportsCsv } from '../server/reports.js';
import { addDays, dateInZone, localInstant } from '../server/dates.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { schemaVersion } from '../server/migrations.js';

const timezone = 'Asia/Kolkata';
const password = 'Workflow-password-123';
const hash = await hashPassword(password);
const before = new Date('2030-01-01T00:00:00Z');
function fixture(configured = true) {
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO departments(id,name) VALUES (1,'Engineering'),(2,'Operations')").run();
  const put = db.prepare("INSERT INTO employees(id,code,name,email,password_hash,role,department_id,manager_id,must_change_password,created_at) VALUES (?,?,?,?,?,?,?,?,0,'2029-01-01T00:00:00Z')");
  put.run(1, 'H1', 'HR One', 'hr@example.test', hash, 'HR', null, null);
  put.run(2, 'M1', 'Manager One', 'manager@example.test', hash, 'MANAGER', 1, 1);
  put.run(3, 'E1', 'Employee One', 'employee@example.test', hash, 'EMPLOYEE', 1, 2);
  put.run(4, 'E2', 'Other Team', 'other@example.test', hash, 'EMPLOYEE', 2, 1);
  put.run(5, 'H2', 'HR Two', 'hr2@example.test', hash, 'HR', null, null);
  if (configured) {
    db.prepare("UPDATE policies SET configured=1,weekdays='[1,2,3,4,5]' WHERE id=1").run();
    for (const type of ['ANNUAL', 'SICK', 'CASUAL', 'WFH']) db.prepare('INSERT INTO policy_allowances(policy_id,type,days) VALUES (1,?,10)').run(type);
  }
  const app = createApp(db, readConfig({}));
  return { db, app, employee: employeeById(db, 3), manager: employeeById(db, 2), hr: employeeById(db, 1) };
}
function input(overrides: Partial<RequestInput> = {}): RequestInput {
  return { type: 'ANNUAL', start_date: '2030-01-07', end_date: '2030-01-07', portion: 'FULL', reason: 'Family plans', ...overrides };
}
async function login(app: ReturnType<typeof createApp>, email = 'hr@example.test') {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/login').send({ email, password }).expect(200);
  return { agent, csrf: response.body.csrf as string };
}

test('pending reservations, rejection, repeat decisions, and insufficient balances stay consistent', () => {
  const { db, employee, manager } = fixture();
  try {
    const row = submitRequest(db, employee, input(), timezone, before);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').pending, 1);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 9);
    assert.throws(() => decideRequest(db, manager, row.id, 'REJECT', '', timezone, before), /comments/);
    decideRequest(db, manager, row.id, 'REJECT', 'Team coverage', timezone, before);
    const count = (db.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n;
    decideRequest(db, manager, row.id, 'REJECT', 'Team coverage', timezone, before);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n, count);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 10);
    db.prepare("UPDATE policy_allowances SET days=0 WHERE type='SICK'").run();
    assert.throws(() => submitRequest(db, employee, input({ type: 'SICK' }), timezone, before), /Insufficient/);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM requests WHERE type='SICK'").get() as { n: number }).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM leave_accounts WHERE type='SICK'").get() as { n: number }).n, 0);
  } finally { db.close(); }
});

test('half days can complement each other, overlap is blocked, and holidays/weekends are not charged', () => {
  const { db, employee } = fixture();
  try {
    submitRequest(db, employee, input({ portion: 'AM' }), timezone, before);
    submitRequest(db, employee, input({ portion: 'PM', type: 'SICK' }), timezone, before);
    assert.throws(() => submitRequest(db, employee, input(), timezone, before), /already covers/);
    assert.throws(() => submitRequest(db, employee, input({ portion: 'AM', end_date: '2030-01-08' }), timezone, before), /one date/);
    db.prepare("INSERT INTO holidays(calendar_id,date,name) VALUES (1,'2030-01-11','Holiday')").run();
    const row = submitRequest(db, employee, input({ start_date: '2030-01-10', end_date: '2030-01-14' }), timezone, before);
    assert.deepEqual(requestDays(db, row.id).map(d => d.date), ['2030-01-10', '2030-01-14']);
    assert.throws(() => submitRequest(db, employee, input({ start_date: '2030-01-12', end_date: '2030-01-13' }), timezone, before), /no chargeable/);
  } finally { db.close(); }
});

test('policy and holiday edits preserve submitted days and existing annual allocations', () => {
  const { db, employee, manager } = fixture();
  try {
    const row = submitRequest(db, employee, input(), timezone, before);
    db.prepare("UPDATE policies SET weekdays='[0]' WHERE id=1").run();
    db.prepare('UPDATE policy_allowances SET days=20').run();
    db.prepare("INSERT INTO holidays(calendar_id,date,name) VALUES (1,'2030-01-07','New holiday')").run();
    decideRequest(db, manager, row.id, 'APPROVE', '', timezone, before);
    assert.equal(requestDays(db, row.id)[0].units, 1);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').allocation, 10);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').approved, 1);
  } finally { db.close(); }
});

test('cross-year requests reserve the correct separate annual accounts', () => {
  const { db, employee } = fixture();
  try {
    db.prepare("UPDATE policies SET weekdays='[0,1,2,3,4,5,6]'").run();
    const row = submitRequest(db, employee, input({ start_date: '2030-12-31', end_date: '2031-01-01' }), timezone, before);
    assert.deepEqual(requestDays(db, row.id).map(d => d.year), [2030, 2031]);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').pending, 1);
    assert.equal(balance(db, employee, 2031, 'ANNUAL').pending, 1);
  } finally { db.close(); }
});

test('only the eligible manager decides; fallback routes to other HR and blocks self-approval', () => {
  const { db, employee, manager, hr } = fixture();
  try {
    const row = submitRequest(db, employee, input(), timezone, before);
    assert.throws(() => decideRequest(db, employee, row.id, 'APPROVE', '', timezone, before), /Self-approval/);
    assert.throws(() => decideRequest(db, hr, row.id, 'APPROVE', '', timezone, before), /assigned manager/);
    db.prepare('UPDATE employees SET active=0 WHERE id=2').run();
    assert.deepEqual(approvers(db, employee).map(a => a.id), [1, 5]);
    decideRequest(db, hr, row.id, 'APPROVE', '', timezone, before);
    const own = submitRequest(db, hr, input(), timezone, before);
    assert.throws(() => decideRequest(db, hr, own.id, 'APPROVE', '', timezone, before), /Self-approval/);
    decideRequest(db, employeeById(db, 5), own.id, 'APPROVE', '', timezone, before);
    assert.equal(getRequest(db, own.id).status, 'APPROVED');
  } finally { db.close(); }
});

test('auto-approval uses strict 168-hour boundary, catches up, excludes WFH and invalid requests', () => {
  const { db, employee, manager } = fixture();
  try {
    const leave = submitRequest(db, employee, input({ start_date: '2030-01-10', end_date: '2030-01-10' }), timezone, before);
    const home = submitRequest(db, employee, input({ type: 'WFH' }), timezone, before);
    const boundary = new Date(before.getTime() + 168 * 3600000);
    assert.equal(autoApprove(db, boundary), 0);
    assert.equal(autoApprove(db, new Date(boundary.getTime() + 1)), 1);
    assert.equal(getRequest(db, leave.id).status, 'APPROVED');
    assert.equal(getRequest(db, home.id).status, 'PENDING');
    decideRequest(db, manager, leave.id, 'APPROVE', '', timezone, boundary);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').approved, 1);
    assert.throws(() => decideRequest(db, manager, leave.id, 'REJECT', 'Late decision', timezone, boundary), /already been decided/);
    assert.equal(autoApprove(db, new Date('2030-02-01T00:00:00Z')), 0);
    const invalid = submitRequest(db, employee, input({ type: 'SICK', start_date: '2030-01-11', end_date: '2030-01-11' }), timezone, before);
    db.prepare('UPDATE employees SET active=0 WHERE id=3').run();
    assert.equal(autoApprove(db, new Date('2030-02-01T00:00:00Z')), 0);
    assert.equal(getRequest(db, invalid.id).status, 'PENDING');
  } finally { db.close(); }
});

test('whole-request cancellations release only on the right transition, with audited HR correction for started leave', () => {
  const { db, employee, manager, hr } = fixture();
  try {
    const pending = submitRequest(db, employee, input(), timezone, before);
    cancelRequest(db, employee, pending.id, 'Plans changed', timezone, before);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 10);
    const approved = submitRequest(db, employee, input(), timezone, before);
    decideRequest(db, manager, approved.id, 'APPROVE', '', timezone, before);
    cancelRequest(db, employee, approved.id, 'Plans changed', timezone, before);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').approved, 1);
    decideRequest(db, manager, approved.id, 'REJECT', 'Coverage decision', timezone, before);
    assert.equal(getRequest(db, approved.id).status, 'APPROVED');
    cancelRequest(db, employee, approved.id, 'Please cancel', timezone, before);
    decideRequest(db, manager, approved.id, 'APPROVE', '', timezone, before);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 10);
    const started = submitRequest(db, employee, input(), timezone, before);
    decideRequest(db, manager, started.id, 'APPROVE', '', timezone, before);
    assert.throws(() => cancelRequest(db, employee, started.id, 'Past', timezone, new Date('2030-01-07T00:00:00Z')), /HR correction/);
    correctRequest(db, hr, started.id, 'Attendance correction', new Date('2030-01-08T00:00:00Z'));
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 10);
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='REQUEST_HR_CORRECTION'").get());
  } finally { db.close(); }
});

test('clocking is idempotent; Home stays pending until WFH approval and sessions retain their work date', () => {
  const { db, employee, manager } = fixture();
  try {
    const now = new Date('2030-01-07T04:00:00Z');
    assert.throws(() => clockIn(db, employee, 'HOME', timezone, now), /Submit a WFH request/);
    const home = submitRequest(db, employee, input({ type: 'WFH' }), timezone, before);
    const event = clockIn(db, employee, 'HOME', timezone, now);
    assert.equal(clockIn(db, employee, 'HOME', timezone, now).id, event.id);
    assert.equal(homeStatus(db, employee.id, '2030-01-07'), 'PENDING');
    decideRequest(db, manager, home.id, 'APPROVE', '', timezone, before);
    assert.equal(homeStatus(db, employee.id, '2030-01-07'), 'APPROVED');
    clockOut(db, employee, new Date('2030-01-07T12:00:00Z'));
    clockOut(db, employee, new Date('2030-01-07T12:01:00Z'));
    assert.equal(attendanceRows(db, employee.id, '2030-01-07', '2030-01-07')[0].minutes, 480);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM clock_events').get() as { n: number }).n, 1);
    clockIn(db, employee, 'OFFICE', timezone, new Date('2030-01-07T12:05:00Z'));
    clockOut(db, employee, new Date('2030-01-07T13:05:00Z'));
    assert.equal(attendanceRows(db, employee.id, '2030-01-07', '2030-01-07')[0].location, 'HOME / OFFICE');
  } finally { db.close(); }
});

test('shift overlaps are blocked, modifications preserve history, and overnight clocking starts on the assigned date', () => {
  const { db, employee, manager } = fixture();
  try {
    db.prepare("INSERT INTO shift_templates(id,name,start_time,end_time) VALUES (1,'Night','22:00','06:00'),(2,'Late','23:00','07:00')").run();
    const shift = saveShift(db, manager, { employee_id: 3, template_id: 1, date: '2030-01-07', reason: 'Coverage' }, timezone, undefined, before);
    assert.throws(() => saveShift(db, manager, { employee_id: 3, template_id: 2, date: '2030-01-07', reason: 'Overlap' }, timezone, undefined, before), /Shift conflict/);
    const modified = saveShift(db, manager, { employee_id: 3, template_id: 2, date: '2030-01-07', reason: 'Later start' }, timezone, shift.id, before);
    assert.equal(modified.previous_id, shift.id);
    assert.ok((db.prepare('SELECT superseded_at FROM shift_assignments WHERE id=?').get(shift.id) as { superseded_at: string }).superseded_at);
    assert.throws(() => saveShift(db, manager, { employee_id: 3, template_id: 2, date: '2030-01-07', reason: 'Stale edit' }, timezone, shift.id, before), /already modified/);
    clockIn(db, employee, 'OFFICE', timezone, new Date('2030-01-07T20:00:00Z')); // Jan 8, 01:30 IST
    clockOut(db, employee, new Date('2030-01-08T01:30:00Z'));
    assert.equal(attendanceRows(db, 3, '2030-01-07', '2030-01-08')[0].date, '2030-01-07');
  } finally { db.close(); }
});

test('missing attendance excludes holidays and approved leave but includes approved WFH; alerts deduplicate', () => {
  const { db, employee, manager } = fixture();
  try {
    db.prepare("INSERT INTO holidays(calendar_id,date,name) VALUES (1,'2030-01-08','Holiday')").run();
    const leave = submitRequest(db, employee, input(), timezone, before);
    decideRequest(db, manager, leave.id, 'APPROVE', '', timezone, before);
    const wfh = submitRequest(db, employee, input({ type: 'WFH', start_date: '2030-01-09', end_date: '2030-01-09' }), timezone, before);
    decideRequest(db, manager, wfh.id, 'APPROVE', '', timezone, before);
    const now = new Date('2030-01-10T04:00:00Z');
    assert.deepEqual(missingDates(db, employee, '2030-01-07', '2030-01-09', timezone, now), ['2030-01-09']);
    assert.ok(runAttendanceAlerts(db, timezone, now) > 0);
    assert.equal(runAttendanceAlerts(db, timezone, now), 0);
    const count = db.prepare("SELECT COUNT(*) n FROM exception_alerts WHERE employee_id=3 AND date='2030-01-09' AND kind='MISSING'").get() as { n: number };
    assert.equal(count.n, 1);
  } finally { db.close(); }
});

test('attendance catch-up survives restart and a multi-year outage without losing exclusions or duplicating alerts', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-attendance-catchup-'));
  const { db, employee, manager } = fixture();
  try {
    db.prepare("UPDATE policies SET weekdays='[0,1,2,3,4,5,6]'").run();
    db.prepare("INSERT INTO holidays(calendar_id,date,name) VALUES (1,'2030-02-04','Holiday')").run();
    const leave = submitRequest(db, employee, input({ start_date: '2030-02-05', end_date: '2030-02-05' }), timezone, before);
    decideRequest(db, manager, leave.id, 'APPROVE', '', timezone, before);
    const wfh = submitRequest(db, employee, input({ type: 'WFH', start_date: '2030-02-08', end_date: '2030-02-08' }), timezone, before);
    decideRequest(db, manager, wfh.id, 'APPROVE', '', timezone, before);
    const status = db.prepare("INSERT INTO audit_logs(actor_id,action,entity,entity_id,details,created_at) VALUES (1,'EMPLOYEE_UPDATED','employees',3,?,?)");
    status.run('{"active":false}', '2030-02-06T00:00:00Z');
    status.run('{"active":true}', '2030-02-08T00:00:00Z');
    clockIn(db, employee, 'OFFICE', timezone, new Date('2030-02-09T04:00:00Z'));
    clockOut(db, employee, new Date('2030-02-09T12:00:00Z'));
    runAttendanceAlerts(db, timezone, new Date('2030-01-10T04:00:00Z'));
    const filename = path.join(directory, 'app.sqlite');
    await db.backup(filename);
    const restarted = openDatabase(filename);
    try {
      const now = new Date('2032-03-20T04:00:00Z');
      assert.ok(runAttendanceAlerts(restarted, timezone, now) > 0);
      const alerts = restarted.prepare("SELECT date FROM exception_alerts WHERE employee_id=3 AND kind='MISSING'").all() as { date: string }[];
      const dates = new Set(alerts.map(row => row.date));
      for (const date of ['2029-01-01', '2030-02-03', '2030-02-08', '2030-12-31', '2031-01-01', '2032-02-29', '2032-03-19']) assert.ok(dates.has(date), date);
      for (const date of ['2028-12-31', '2030-02-04', '2030-02-05', '2030-02-06', '2030-02-07', '2030-02-09', '2032-03-20']) assert.equal(dates.has(date), false, date);
      const message = 'Missing attendance for 2030-02-03. Contact your reporting manager if this is incorrect.';
      assert.equal((restarted.prepare('SELECT COUNT(*) n FROM notifications WHERE employee_id=3 AND message=?').get(message) as { n: number }).n, 1);
      assert.ok(restarted.prepare('SELECT id FROM notifications WHERE employee_id=2 AND message=?').get(`${employee.name}: missing attendance for 2030-02-03.`));
      const total = (restarted.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n;
      assert.equal(runAttendanceAlerts(restarted, timezone, now), 0);
      assert.equal((restarted.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n, total);
      assert.equal((restarted.prepare('SELECT checked_through FROM attendance_alert_progress WHERE employee_id=3').get() as { checked_through: string }).checked_through, '2032-03-19');
    } finally { restarted.close(); }
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('attendance catch-up checkpoints roll back with notifications when delivery fails', () => {
  const { db } = fixture();
  try {
    db.exec(`CREATE TRIGGER fail_attendance_notice BEFORE INSERT ON notifications
      WHEN NEW.message LIKE '%missing attendance%' BEGIN SELECT RAISE(ABORT,'Notification failed'); END`);
    const now = new Date('2030-01-10T04:00:00Z');
    assert.throws(() => runAttendanceAlerts(db, timezone, now), /Notification failed/);
    for (const table of ['attendance_alert_progress', 'exception_alerts', 'notifications']) {
      assert.equal((db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n, 0, table);
    }
    db.exec('DROP TRIGGER fail_attendance_notice');
    assert.ok(runAttendanceAlerts(db, timezone, now) > 0);
    assert.equal(runAttendanceAlerts(db, timezone, now), 0);
  } finally { db.close(); }
});

test('attendance progress revisits recent leave corrections and overnight shifts after their grace period', () => {
  const { db, employee, manager, hr } = fixture();
  try {
    const leave = submitRequest(db, employee, input(), timezone, before);
    decideRequest(db, manager, leave.id, 'APPROVE', '', timezone, before);
    db.prepare("INSERT INTO shift_templates(id,name,start_time,end_time) VALUES (1,'Night','22:00','06:00')").run();
    saveShift(db, manager, { employee_id: 3, template_id: 1, date: '2030-01-08', reason: 'Night duty' }, timezone, undefined, before);
    runAttendanceAlerts(db, timezone, new Date('2030-01-09T00:30:00Z')); // 06:00 IST, before grace ends.
    const hasAlert = (date: string) => Boolean(db.prepare("SELECT date FROM exception_alerts WHERE employee_id=3 AND date=? AND kind='MISSING'").get(date));
    assert.equal(hasAlert('2030-01-07'), false);
    assert.equal(hasAlert('2030-01-08'), false);
    correctRequest(db, hr, leave.id, 'Employee did not take leave');
    runAttendanceAlerts(db, timezone, new Date('2030-01-09T01:30:00Z')); // 07:00 IST, exactly at deadline.
    assert.equal(hasAlert('2030-01-07'), true);
    assert.equal(hasAlert('2030-01-08'), true);
  } finally { db.close(); }
});

test('reports reconcile clock, leave, WFH, and missing records and escape CSV formulas', () => {
  const { db, employee, manager } = fixture();
  try {
    clockIn(db, employee, 'OFFICE', timezone, new Date('2030-01-07T04:00:00Z'));
    clockOut(db, employee, new Date('2030-01-07T12:00:00Z'));
    const leave = submitRequest(db, employee, input({ start_date: '2030-01-08', end_date: '2030-01-08' }), timezone, before);
    decideRequest(db, manager, leave.id, 'APPROVE', '', timezone, before);
    const wfh = submitRequest(db, employee, input({ type: 'WFH', start_date: '2030-01-09', end_date: '2030-01-09' }), timezone, before);
    decideRequest(db, manager, wfh.id, 'APPROVE', '', timezone, before);
    const report = monthlyReport(db, employee, '2030-01', timezone, new Date('2030-02-01T00:00:00Z'));
    assert.equal(report.minutes, report.days.reduce((sum, d) => sum + d.minutes, 0));
    assert.equal(report.minutes, 480);
    assert.equal(report.approved_leave_days, 1);
    assert.equal(report.approved_wfh_days, 1);
    assert.equal(report.attended_days, 1);
    assert.equal(report.days.find(d => d.date === '2030-01-09')!.missing, true);
    assert.match(reportsCsv([{ ...report, name: '=FORMULA()' }]), /"'=FORMULA\(\)"/);
  } finally { db.close(); }
});

test('HR configures company/department policies, calendars, and reasoned adjustments through the API', async () => {
  const { db, app, employee } = fixture(false);
  try {
    const hr = await login(app), staff = await login(app, 'employee@example.test');
    await staff.agent.post('/api/leave/requests').set('X-CSRF-Token', staff.csrf).send(input()).expect(409);
    const body = { department_id: null, calendar_id: 1, weekdays: [1, 2, 3, 4, 5], allowances: { ANNUAL: 20, SICK: 5, CASUAL: 3, WFH: 10 } };
    await staff.agent.post('/api/admin/policies').set('X-CSRF-Token', staff.csrf).send(body).expect(403);
    await hr.agent.post('/api/admin/policies').set('X-CSRF-Token', hr.csrf).send(body).expect(200);
    const calendar = await hr.agent.post('/api/admin/calendars').set('X-CSRF-Token', hr.csrf).send({ name: 'Department calendar' }).expect(201);
    await hr.agent.post('/api/admin/policies').set('X-CSRF-Token', hr.csrf).send({ ...body, department_id: 1, calendar_id: calendar.body.id, allowances: { ...body.allowances, ANNUAL: 7 } }).expect(200);
    assert.equal(effectivePolicy(db, employee).calendar_id, calendar.body.id);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').allocation, 7);
    await hr.agent.post('/api/admin/balance-adjustments').set('X-CSRF-Token', hr.csrf).send({ employee_id: 3, year: 2030, type: 'ANNUAL', days: 2, reason: 'Joining adjustment' }).expect(201);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 9);
    await hr.agent.post('/api/admin/balance-adjustments').set('X-CSRF-Token', hr.csrf).send({ employee_id: 3, year: 2030, type: 'ANNUAL', days: -10, reason: 'Too large' }).expect(409);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').available, 9);
  } finally { db.close(); }
});

test('business APIs and CSV downloads enforce own/team/organization permissions and prevent racing decisions', async () => {
  const { db, app, employee } = fixture();
  try {
    const row = submitRequest(db, employee, input(), timezone, before);
    const staff = await login(app, 'employee@example.test'), manager = await login(app, 'manager@example.test'), outsider = await login(app, 'other@example.test');
    for (const endpoint of ['/leave/balances', '/leave/requests', '/leave/adjustments', '/attendance', '/shifts', '/reports/monthly', '/reports/monthly.csv']) {
      await staff.agent.get(`/api${endpoint}?employee_id=4`).expect(403);
      await manager.agent.get(`/api${endpoint}?employee_id=4`).expect(403);
    }
    await outsider.agent.post(`/api/leave/requests/${row.id}/decision`).set('X-CSRF-Token', outsider.csrf).send({ decision: 'APPROVE' }).expect(403);
    const results = await Promise.all(['APPROVE', 'REJECT'].map(decision => manager.agent.post(`/api/leave/requests/${row.id}/decision`).set('X-CSRF-Token', manager.csrf).send({ decision, comment: 'Concurrent decision' })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const final = getRequest(db, row.id);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').pending, 0);
    assert.equal(balance(db, employee, 2030, 'ANNUAL').approved, final.status === 'APPROVED' ? 1 : 0);
    const exportResponse = await manager.agent.get('/api/reports/monthly.csv?month=2030-01').expect(200);
    assert.match(exportResponse.headers['content-type'], /text\/csv/);
    assert.ok(!exportResponse.text.includes('Other Team'));
    assert.ok(exportResponse.text.includes('Employee One'));
  } finally { db.close(); }
});

test('timezone conversion does not depend on the host timezone and skips no dates across a year boundary', () => {
  assert.equal(dateInZone(new Date('2030-01-01T20:00:00Z'), timezone), '2030-01-02');
  assert.equal(localInstant('2030-01-07', '22:00', timezone), '2030-01-07T16:30:00.000Z');
  assert.equal(addDays('2030-12-31', 1), '2031-01-01');
  assert.throws(() => localInstant('2030-03-10', '02:30', 'America/New_York'), /does not exist/);
});

test('reactivation does not create missing attendance for an inactive employment period', () => {
  const { db, employee } = fixture();
  try {
    const put = db.prepare("INSERT INTO audit_logs(actor_id,action,entity,entity_id,details,created_at) VALUES (1,'EMPLOYEE_UPDATED','employees',3,?,?)");
    put.run('{"active":false}', '2030-01-07T00:00:00Z');
    put.run('{"active":true}', '2030-01-09T00:00:00Z');
    assert.deepEqual(missingDates(db, employee, '2030-01-07', '2030-01-09', timezone, new Date('2030-01-10T00:00:00Z')), ['2030-01-09']);
    const report = monthlyReport(db, employee, '2030-01', timezone, new Date('2030-02-01T00:00:00Z'));
    assert.equal(report.days.find(d => d.date === '2030-01-08')!.working_day, false);
  } finally { db.close(); }
});

test('a foundation-version backup upgrades on restore without losing employee accounts', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-legacy-'));
  const { db } = fixture();
  const source = path.join(directory, 'legacy.sqlite'), target = path.join(directory, 'restored.sqlite');
  try {
    await db.backup(source);
    const legacy = openDatabase(source);
    try {
      legacy.pragma('foreign_keys=OFF');
      for (const table of ['email_outbox', 'attendance_alert_progress', 'clock_events', 'attendance', 'shift_assignments', 'shift_templates', 'exception_alerts', 'request_days', 'requests', 'balance_adjustments', 'leave_accounts', 'holidays', 'policy_allowances', 'policies', 'holiday_calendars', 'leave_types']) legacy.exec(`DROP TABLE ${table}`);
      legacy.pragma('user_version=1');
    } finally { legacy.close(); }
    await promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/cli.ts', 'restore', source], {
      env: { ...process.env, DATABASE_PATH: target, BACKUP_DIR: path.join(directory, 'backups') },
    });
    const restored = openDatabase(target);
    try {
      assert.equal(restored.pragma('user_version', { simple: true }), schemaVersion);
      assert.equal((restored.prepare('SELECT COUNT(*) n FROM employees').get() as { n: number }).n, 5);
      assert.equal((restored.prepare('SELECT password_hash FROM employees WHERE id=1').get() as { password_hash: string }).password_hash, hash);
      assert.equal((restored.prepare('SELECT COUNT(*) n FROM sessions').get() as { n: number }).n, 0);
      assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
    } finally { restored.close(); }
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('version-two databases upgrade attendance progress without losing existing requests or alerts', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-v2-upgrade-'));
  const filename = path.join(directory, 'app.sqlite');
  const { db, employee } = fixture();
  try {
    const leave = submitRequest(db, employee, input(), timezone, before);
    db.prepare("INSERT INTO exception_alerts(employee_id,date,kind) VALUES (3,'2029-01-01','MISSING')").run();
    await db.backup(filename);
    const legacy = openDatabase(filename);
    try { legacy.exec('DROP TABLE email_outbox; DROP TABLE attendance_alert_progress; PRAGMA user_version=2;'); }
    finally { legacy.close(); }
    const upgraded = openDatabase(filename);
    const now = new Date('2030-01-10T04:00:00Z');
    try {
      assert.equal(upgraded.pragma('user_version', { simple: true }), schemaVersion);
      assert.equal(getRequest(upgraded, leave.id).status, 'PENDING');
      assert.equal(balance(upgraded, employee, 2030, 'ANNUAL').pending, 1);
      assert.ok(runAttendanceAlerts(upgraded, timezone, now) > 0);
      assert.equal((upgraded.prepare("SELECT COUNT(*) n FROM exception_alerts WHERE employee_id=3 AND date='2029-01-01' AND kind='MISSING'").get() as { n: number }).n, 1);
      assert.equal(upgraded.pragma('integrity_check', { simple: true }), 'ok');
    } finally { upgraded.close(); }
    const reopened = openDatabase(filename);
    try { assert.equal(runAttendanceAlerts(reopened, timezone, now), 0); }
    finally { reopened.close(); }
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('the real server catches up overdue leave and historical attendance at startup, keeping WFH manual', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-startup-'));
  const databasePath = path.join(directory, 'app.sqlite');
  const { db, employee } = fixture();
  const now = new Date(), submitted = new Date(now.getTime() - 169 * 3600000);
  const today = dateInZone(now, timezone);
  db.prepare('UPDATE employees SET created_at=?').run(new Date(now.getTime() - 400 * 86400000).toISOString());
  // Every weekday is enabled so this test also works when run over a weekend.
  db.prepare("UPDATE policies SET weekdays='[0,1,2,3,4,5,6]'").run();
  const leave = submitRequest(db, employee, input({ start_date: addDays(today, 14), end_date: addDays(today, 14) }), timezone, submitted);
  const wfh = submitRequest(db, employee, input({ type: 'WFH', start_date: addDays(today, 15), end_date: addDays(today, 15) }), timezone, submitted);
  await db.backup(databasePath); db.close();
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), APP_ORIGIN: origin, APP_TIMEZONE: timezone,
      DATABASE_PATH: databasePath, BACKUP_DIR: path.join(directory, 'backups'), TLS_CERT_PATH: '', TLS_KEY_PATH: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', value => { stderr += value; });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${stderr}`)), 10000);
      child.stdout.on('data', value => { if (String(value).includes('Leave Management:')) { clearTimeout(timer); resolve(); } });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${stderr}`)); });
    });
    const result = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: employee.email, password }) });
    assert.equal(result.status, 200);
    const cookie = result.headers.get('set-cookie')!.split(';')[0];
    const requests = await (await fetch(origin + '/api/leave/requests', { headers: { Cookie: cookie } })).json() as { id: number; status: string }[];
    assert.equal(requests.find(r => r.id === leave.id)?.status, 'APPROVED');
    assert.equal(requests.find(r => r.id === wfh.id)?.status, 'PENDING');
    const observed = openDatabase(databasePath);
    try {
      assert.ok(observed.prepare("SELECT date FROM exception_alerts WHERE employee_id=? AND date=? AND kind='MISSING'").get(employee.id, addDays(today, -40)));
      assert.equal((observed.prepare('SELECT checked_through FROM attendance_alert_progress WHERE employee_id=?').get(employee.id) as { checked_through: string }).checked_through, addDays(today, -1));
    } finally { observed.close(); }
  } finally { child.kill('SIGTERM'); await exited; rmSync(directory, { recursive: true, force: true }); }
});
