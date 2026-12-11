import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, type Db } from '../server/database.js';
import { readConfig } from '../server/config.js';
import { configureEmail, createEmailWorker } from '../server/email.js';
import { employeeById } from '../server/workflow-common.js';
import { autoApprove, cancelRequest, correctRequest, decideRequest, submitRequest } from '../server/leave.js';
import { schemaVersion } from '../server/migrations.js';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { newSession } from '../server/security.js';
import { saveShift } from '../server/shifts.js';
import { runAttendanceAlerts } from '../server/attendance.js';

const config = readConfig({ EMAIL_ENABLED: 'true', BREVO_API_KEY: 'test-api-key', EMAIL_FROM_ADDRESS: 'leave@example.test' }).email;
const before = new Date('2030-01-01T00:00:00Z');
const timezone = 'Asia/Kolkata';
function fixture(enabled = true) {
  const db = openDatabase(':memory:');
  const insert = db.prepare("INSERT INTO employees(id,code,name,email,password_hash,role,manager_id,must_change_password,created_at) VALUES (?,?,?,?,?,?,?,0,'2029-01-01T00:00:00Z')");
  insert.run(1, 'HR', 'HR', 'hr@example.test', 'unused', 'HR', null);
  insert.run(2, 'M', 'Manager', 'manager@example.test', 'unused', 'MANAGER', 1);
  insert.run(3, 'E', 'Employee <One>', 'employee@example.test', 'unused', 'EMPLOYEE', 2);
  db.prepare('UPDATE policies SET configured=1').run();
  for (const type of ['ANNUAL', 'SICK', 'CASUAL', 'WFH']) db.prepare('INSERT INTO policy_allowances VALUES (1,?,20)').run(type);
  configureEmail(db, { ...config, enabled });
  return { db, employee: employeeById(db, 3), manager: employeeById(db, 2), hr: employeeById(db, 1) };
}
function submit(db: Db, type: 'ANNUAL' | 'WFH' = 'ANNUAL') {
  return submitRequest(db, employeeById(db, 3), { type, start_date: '2030-01-07', end_date: '2030-01-07', portion: 'AM', reason: 'Private reason' }, timezone, before);
}
function messages(db: Db) {
  return db.prepare(`SELECT e.id employee_id,o.* FROM email_outbox o
    JOIN notifications n ON n.id=o.notification_id JOIN employees e ON e.id=n.employee_id ORDER BY o.rowid`).all() as {
      id: string; employee_id: number; subject: string; body: string; status: string; attempts: number; next_attempt_at: number; last_error: string | null;
    }[];
}
const accepted: typeof fetch = async () => new Response('{"messageId":"test"}', { status: 201 });

function apiFixture(enabled = true) {
  const f = fixture(enabled);
  const app = createApp(f.db, readConfig({ EMAIL_ENABLED: enabled ? 'true' : 'false', BREVO_API_KEY: config.apiKey, EMAIL_FROM_ADDRESS: config.fromAddress }));
  function client(employeeId = 1) {
    const session = newSession(f.db, employeeId, 1);
    return (method: 'post' | 'patch' | 'delete', url: string) => request(app)[method](url)
      .set('Cookie', `session=${session.token}`).set('X-CSRF-Token', session.csrf);
  }
  return { ...f, client, hrApi: client() };
}

function addDepartments(db: Db) {
  db.exec(`INSERT INTO departments(id,name) VALUES (1,'Engineering'),(2,'Operations');
    UPDATE employees SET department_id=CASE WHEN id=3 THEN 1 ELSE 2 END WHERE id IN (2,3);
    INSERT INTO employees(id,code,name,email,password_hash,role,department_id,manager_id,active,must_change_password)
      VALUES (4,'E2','Other','other@example.test','unused','EMPLOYEE',2,2,1,0),
        (5,'E3','Inactive','inactive@example.test','unused','EMPLOYEE',1,2,0,0);`);
}

test('shift assignment and modification email the employee with local times and timezone', async () => {
  const { db, manager } = fixture();
  try {
    db.exec("INSERT INTO shift_templates(id,name,start_time,end_time) VALUES (1,'Night','22:00','06:00'),(2,'Day','09:00','17:00')");
    const shift = saveShift(db, manager, { employee_id: 3, template_id: 1, date: '2030-01-07', reason: 'Night coverage' }, timezone, undefined, before);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3]);
    assert.match(messages(db)[0].subject, /shift assigned/);
    assert.match(messages(db)[0].body, /Start: 2030-01-07 22:00/);
    assert.match(messages(db)[0].body, /End: 2030-01-08 06:00/);
    assert.match(messages(db)[0].body, /Asia\/Kolkata/);
    saveShift(db, manager, { employee_id: 3, template_id: 2, date: '2030-01-08', reason: 'Changed' }, timezone, shift.id, before);
    assert.equal(messages(db).length, 2);
    assert.match(messages(db)[1].subject, /shift modified/);
    assert.throws(() => saveShift(db, manager, { employee_id: 3, template_id: 2, date: '2030-01-09', reason: 'Repeated' }, timezone, shift.id, before), /already modified/);
    assert.equal(messages(db).length, 2);
    const subjects: string[] = [];
    await createEmailWorker(db, config, async (_url, init) => {
      const body = JSON.parse(init!.body as string);
      assert.equal(body.to[0].email, 'employee@example.test');
      assert.match(body.textContent, /review this update/);
      subjects.push(body.subject); return accepted('');
    }).run();
    assert.equal(subjects.length, 2);
    assert.ok(messages(db).every(m => m.status === 'SENT'));
  } finally { db.close(); }
});

test('failed shift enqueue rolls back the assignment and notice; disabled email still allows shifts', () => {
  const { db, manager } = fixture();
  try {
    db.exec("INSERT INTO shift_templates(id,name,start_time,end_time) VALUES (1,'Day','09:00','17:00')");
    db.exec("CREATE TRIGGER fail_email BEFORE INSERT ON email_outbox BEGIN SELECT RAISE(ABORT,'Queue failed'); END");
    const input = { employee_id: 3, template_id: 1, date: '2030-01-07', reason: 'Coverage' };
    assert.throws(() => saveShift(db, manager, input, timezone, undefined, before), /Queue failed/);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM shift_assignments').get() as { n: number }).n, 0);
    assert.equal((db.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n, 0);
    configureEmail(db, { ...config, enabled: false });
    saveShift(db, manager, input, timezone, undefined, before);
    assert.equal(messages(db).length, 0);
  } finally { db.close(); }
});

test('account creation, profile updates, reset and password change notify without exposing passwords', async () => {
  const { db, hrApi, client } = apiFixture();
  try {
    const password = 'Temporary-password-123';
    const input = { code: 'NEW', name: 'New Employee', email: 'new@example.test', role: 'EMPLOYEE', manager_id: 2, department_id: null, temporary_password: password };
    const created = await hrApi('post', '/api/admin/employees').send(input).expect(201);
    assert.equal(messages(db).length, 1);
    assert.equal(messages(db)[0].employee_id, created.body.id);
    assert.match(messages(db)[0].subject, /account is ready/);
    await hrApi('post', '/api/admin/employees').send(input).expect(409);
    assert.equal(messages(db).length, 1);
    await hrApi('patch', `/api/admin/employees/${created.body.id}`).send({ name: 'Updated' }).expect(200);
    assert.match(messages(db).at(-1)!.subject, /account updated/);
    await hrApi('patch', `/api/admin/employees/${created.body.id}`).send({ name: 'Updated' }).expect(200);
    assert.equal(messages(db).length, 2);
    await hrApi('post', `/api/admin/employees/${created.body.id}/reset-password`).send({ temporary_password: password }).expect(200);
    assert.match(messages(db).at(-1)!.subject, /password reset/);
    const employeeApi = client(created.body.id);
    await employeeApi('post', '/api/auth/password').send({ current_password: password, new_password: 'Changed-password-456' }).expect(200);
    assert.match(messages(db).at(-1)!.subject, /password changed/);
    assert.doesNotMatch(JSON.stringify(messages(db)), /Temporary-password-123|Changed-password-456|argon2/);
  } finally { db.close(); }
});

test('balance adjustments notify the affected employee; invalid adjustments and unauthorized edits do not', async () => {
  const { db, hrApi, client } = apiFixture();
  try {
    const input = { employee_id: 3, year: 2030, type: 'ANNUAL', days: 2, reason: 'Joining credit' };
    await client(3)('post', '/api/admin/balance-adjustments').send(input).expect(403);
    assert.equal(messages(db).length, 0);
    await hrApi('post', '/api/admin/balance-adjustments').send(input).expect(201);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3]);
    assert.match(messages(db)[0].body, /adjusted by 2 days/);
    await hrApi('post', '/api/admin/balance-adjustments').send({ ...input, days: -100 }).expect(409);
    assert.equal(messages(db).length, 1);
  } finally { db.close(); }
});

test('policy emails respect department overrides, inactive accounts, no-op saves and removal', async () => {
  const { db, hrApi } = apiFixture();
  try {
    addDepartments(db);
    const input = { department_id: null as number | null, calendar_id: 1, weekdays: [1,2,3,4,5], allowances: { ANNUAL: 21, SICK: 20, CASUAL: 20, WFH: 20 } };
    await hrApi('post', '/api/admin/policies').send(input).expect(200);
    assert.deepEqual(messages(db).map(m => m.employee_id), [2,3,4]);
    db.exec('DELETE FROM email_outbox');
    const saved = await hrApi('post', '/api/admin/policies').send({ ...input, department_id: 1 }).expect(200);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3]);
    db.exec('DELETE FROM email_outbox');
    await hrApi('post', '/api/admin/policies').send({ ...input, allowances: { ...input.allowances, ANNUAL: 22 } }).expect(200);
    assert.deepEqual(messages(db).map(m => m.employee_id), [2,4]);
    const count = messages(db).length;
    await hrApi('post', '/api/admin/policies').send({ ...input, weekdays: [5,4,3,2,1], allowances: { ...input.allowances, ANNUAL: 22 } }).expect(200);
    assert.equal(messages(db).length, count);
    db.exec('DELETE FROM email_outbox');
    await hrApi('delete', `/api/admin/policies/${saved.body.id}`).expect(200);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3]);
    assert.match(messages(db)[0].body, /company policy now applies/);
  } finally { db.close(); }
});

test('holiday emails only reach active employees using that effective calendar', async () => {
  const { db, hrApi } = apiFixture();
  try {
    addDepartments(db);
    db.exec("INSERT INTO holiday_calendars(id,name) VALUES (2,'Department calendar'),(3,'Unused'); INSERT INTO policies(department_id,calendar_id,configured) VALUES (1,2,1)");
    const holiday = await hrApi('post', '/api/admin/holidays').send({ calendar_id: 2, date: '2030-01-07', name: 'Department day' }).expect(201);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3]);
    assert.match(messages(db)[0].body, /Department day, 2030-01-07/);
    await hrApi('delete', `/api/admin/holidays/${holiday.body.id}`).expect(200);
    assert.equal(messages(db).length, 2);
    assert.match(messages(db)[1].body, /removed a holiday/);
    await hrApi('post', '/api/admin/holidays').send({ calendar_id: 3, date: '2030-01-08', name: 'Unused' }).expect(201);
    assert.equal(messages(db).length, 2);
  } finally { db.close(); }
});

test('attendance emails cover recent missing dates and open clocks without mailing old catch-up history', () => {
  const { db } = fixture();
  try {
    db.exec("UPDATE employees SET active=0 WHERE id IN (1,2); UPDATE employees SET created_at='2030-01-01T00:00:00Z' WHERE id=3");
    const now = new Date('2030-01-10T12:00:00Z');
    runAttendanceAlerts(db, timezone, now);
    assert.equal(messages(db).length, 1);
    assert.match(messages(db)[0].body, /2030-01-09/);
    assert.ok((db.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n > 1);
    runAttendanceAlerts(db, timezone, now);
    assert.equal(messages(db).length, 1);
    db.exec("INSERT INTO attendance(id,employee_id,date,location) VALUES (1,3,'2030-01-10','OFFICE'); INSERT INTO clock_events(attendance_id,employee_id,location,clock_in) VALUES (1,3,'OFFICE','2030-01-09T12:00:00Z')");
    runAttendanceAlerts(db, timezone, now);
    assert.match(messages(db).at(-1)!.body, /open for more than 18 hours/);
    const count = messages(db).length;
    runAttendanceAlerts(db, timezone, now);
    assert.equal(messages(db).length, count);
  } finally { db.close(); }
});

test('email configuration is opt-in and requires credentials and a valid sender', () => {
  assert.equal(readConfig({}).email.enabled, false);
  assert.throws(() => readConfig({ EMAIL_ENABLED: 'true' }), /BREVO_API_KEY/);
  assert.throws(() => readConfig({ EMAIL_ENABLED: 'true', BREVO_API_KEY: 'key' }), /EMAIL_FROM_ADDRESS/);
  assert.throws(() => readConfig({ EMAIL_ENABLED: 'false', EMAIL_FROM_ADDRESS: 'invalid' }));
  assert.throws(() => readConfig({ EMAIL_ENABLED: 'yes' }));
});

test('submission emails go to the employee and manager with dates, without the private reason', () => {
  const { db } = fixture();
  try {
    const row = submit(db);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3, 2]);
    const manager = messages(db)[1];
    assert.match(manager.subject, new RegExp(`ANNUAL request #${row.id}`));
    assert.match(manager.body, /Employee <One> submitted ANNUAL/);
    assert.match(manager.body, /2030-01-07/);
    assert.match(manager.body, /Portion: AM/);
    assert.doesNotMatch(manager.body, /Private reason/);
  } finally { db.close(); }
});

test('HR fallback excludes inactive managers and disabled mode does not queue or backfill', async () => {
  const { db } = fixture(false);
  try {
    const row = submit(db);
    assert.equal(messages(db).length, 0);
    let calls = 0;
    await createEmailWorker(db, { ...config, enabled: false }, async () => { calls++; return accepted(''); }).run();
    assert.equal(calls, 0);
    configureEmail(db, config);
    assert.equal(messages(db).length, 0);
    cancelRequest(db, employeeById(db, 3), row.id, 'Change', timezone, before);
    db.prepare('DELETE FROM email_outbox').run();
    db.prepare('UPDATE employees SET active=0 WHERE id=2').run();
    submit(db, 'WFH');
    assert.deepEqual(messages(db).map(m => m.employee_id), [3, 1]);
  } finally { db.close(); }
});

test('leave changes and in-app notices roll back if email enqueue fails', () => {
  const { db } = fixture();
  try {
    db.exec("CREATE TRIGGER fail_email BEFORE INSERT ON email_outbox BEGIN SELECT RAISE(ABORT,'Queue failed'); END");
    assert.throws(() => submit(db), /Queue failed/);
    for (const table of ['requests', 'request_days', 'notifications', 'email_outbox', 'leave_accounts']) {
      assert.equal((db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n, 0, table);
    }
  } finally { db.close(); }
});

test('decisions, cancellation, and HR correction queue once per workflow event', () => {
  const { db, employee, manager, hr } = fixture();
  try {
    const row = submit(db);
    decideRequest(db, manager, row.id, 'APPROVE', '', timezone, before);
    assert.deepEqual(messages(db).map(m => m.employee_id), [3, 2, 3]);
    decideRequest(db, manager, row.id, 'APPROVE', '', timezone, before);
    assert.equal(messages(db).length, 3);
    cancelRequest(db, employee, row.id, 'Change', timezone, before);
    cancelRequest(db, employee, row.id, 'Change', timezone, before);
    assert.equal(messages(db).length, 5);
    decideRequest(db, manager, row.id, 'APPROVE', '', timezone, before);
    assert.match(messages(db).at(-1)!.body, /cancelled/);
    const other = submit(db);
    decideRequest(db, manager, other.id, 'APPROVE', '', timezone, before);
    correctRequest(db, hr, other.id, 'Correction', before);
    const count = messages(db).length;
    correctRequest(db, hr, other.id, 'Correction', before);
    assert.equal(messages(db).length, count);
    assert.deepEqual(messages(db).slice(-2).map(m => m.employee_id), [3, 2]);
  } finally { db.close(); }
});

test('rejection and auto-approval notify employees; WFH remains manual', () => {
  const { db, manager } = fixture();
  try {
    const row = submit(db);
    decideRequest(db, manager, row.id, 'REJECT', 'Please choose another date', timezone, before);
    decideRequest(db, manager, row.id, 'REJECT', 'Please choose another date', timezone, before);
    assert.equal(messages(db).length, 3);
    assert.match(messages(db).at(-1)!.body, /rejected/);
    const automatic = submit(db);
    assert.equal(autoApprove(db, new Date('2030-01-09T00:00:00Z')), 1);
    assert.equal(autoApprove(db, new Date('2030-01-09T00:00:00Z')), 0);
    assert.deepEqual(messages(db).slice(-2).map(m => m.employee_id), [3, 2]);
    assert.match(messages(db).at(-1)!.body, /automatically approved/);
    correctRequest(db, employeeById(db, 1), automatic.id, 'Correction', before);
    submit(db, 'WFH');
    const count = messages(db).length;
    assert.equal(autoApprove(db, new Date('2030-01-09T00:00:00Z')), 0);
    assert.equal(messages(db).length, count);
  } finally { db.close(); }
});

test('worker uses the Brevo API, escapes HTML, and sends each queued notice only once', async () => {
  const { db } = fixture();
  try {
    submit(db);
    const recipients: string[] = [];
    const worker = createEmailWorker(db, config, async (url, init) => {
      assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal);
      assert.equal(new Headers(init?.headers).get('api-key'), 'test-api-key');
      const body = JSON.parse(init!.body as string);
      assert.equal(body.sender.email, config.fromAddress);
      assert.equal(body.to.length, 1);
      recipients.push(body.to[0].email);
      assert.match(body.textContent, /http:\/\/localhost:3000/);
      assert.doesNotMatch(body.htmlContent, /Employee <One>/);
      assert.match(body.htmlContent, /Employee &lt;One&gt;/);
      return accepted('');
    });
    await worker.run();
    await worker.run();
    assert.deepEqual(recipients, ['employee@example.test', 'manager@example.test']);
    assert.ok(messages(db).every(m => m.status === 'SENT' && m.attempts === 1));
    await worker.stop();
  } finally { db.close(); }
});

test('provider failures persist a safe error and honor retry-after without blocking leave', async () => {
  const { db } = fixture();
  try {
    const row = submit(db);
    let calls = 0;
    const logs: string[] = [];
    const worker = createEmailWorker(db, config, async () => {
      calls++;
      return new Response('test-api-key employee@example.test', { status: 429, headers: { 'retry-after': '120' } });
    }, message => logs.push(message));
    await worker.run(1000);
    assert.equal(calls, 1);
    assert.equal(messages(db)[0].next_attempt_at, 121000);
    assert.equal(messages(db)[0].last_error, 'Brevo HTTP 429');
    assert.doesNotMatch(logs.join(' '), /test-api-key|employee@example/);
    await worker.run(120999);
    assert.equal(calls, 1);
    assert.equal((db.prepare('SELECT status FROM requests WHERE id=?').get(row.id) as { status: string }).status, 'PENDING');
    await worker.stop();
    await createEmailWorker(db, config, accepted).run(121000);
    assert.ok(messages(db).every(m => m.status === 'SENT'));
    assert.equal(messages(db)[0].attempts, 2);
  } finally { db.close(); }
});

test('network errors do not expose secrets and inactive recipients are skipped', async () => {
  const { db } = fixture();
  try {
    submit(db);
    const logs: string[] = [];
    const worker = createEmailWorker(db, config, async () => { throw new Error('test-api-key'); }, message => logs.push(message));
    await worker.run(0);
    await worker.stop();
    assert.doesNotMatch(logs.join(' '), /test-api-key/);
    db.prepare('UPDATE employees SET active=0 WHERE id=3').run();
    const recipients: string[] = [];
    await createEmailWorker(db, config, async (_url, init) => {
      recipients.push(JSON.parse(init!.body as string).to[0].email); return accepted('');
    }).run(60000);
    assert.deepEqual(recipients, ['manager@example.test']);
    assert.equal(messages(db)[0].status, 'SKIPPED');
  } finally { db.close(); }
});

test('overlapping runs share a batch and stop waits for the active send', async () => {
  const { db } = fixture();
  try {
    submit(db);
    let finish!: (value: Response) => void;
    let calls = 0;
    const worker = createEmailWorker(db, config, async () => { calls++; return new Promise(resolve => { finish = resolve; }); });
    const first = worker.run();
    assert.equal(worker.run(), first);
    const stopping = worker.stop();
    finish(new Response(null, { status: 201 }));
    await stopping;
    await worker.run();
    assert.equal(calls, 1);
    assert.deepEqual(messages(db).map(m => m.status), ['SENT', 'PENDING']);
  } finally { db.close(); }
});

test('version-three upgrade preserves history and the pending queue survives reopening', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-email-'));
  const filename = path.join(directory, 'app.sqlite');
  const { db } = fixture(false);
  try {
    submit(db);
    await db.backup(filename);
    const legacy = openDatabase(filename);
    legacy.exec('DROP TABLE email_outbox; PRAGMA user_version=3;');
    legacy.close();
    const upgraded = openDatabase(filename);
    assert.equal(upgraded.pragma('user_version', { simple: true }), schemaVersion);
    assert.equal((upgraded.prepare('SELECT COUNT(*) n FROM notifications').get() as { n: number }).n, 2);
    assert.equal(messages(upgraded).length, 0);
    configureEmail(upgraded, config);
    cancelRequest(upgraded, employeeById(upgraded, 3), 1, 'Change', timezone, before);
    upgraded.close();
    const reopened = openDatabase(filename);
    try {
      assert.equal(messages(reopened).length, 2);
      await createEmailWorker(reopened, config, accepted).run();
      assert.ok(messages(reopened).every(m => m.status === 'SENT'));
      assert.equal(reopened.pragma('integrity_check', { simple: true }), 'ok');
    } finally { reopened.close(); }
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});
