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

const config = readConfig({ EMAIL_ENABLED: 'true', BREVO_API_KEY: 'test-api-key', EMAIL_FROM_ADDRESS: 'leave@example.test' }).email;
const before = new Date('2030-01-01T00:00:00Z');
const timezone = 'Asia/Kolkata';
function fixture(enabled = true) {
  const db = openDatabase(':memory:');
  const insert = db.prepare('INSERT INTO employees(id,code,name,email,password_hash,role,manager_id) VALUES (?,?,?,?,?,?,?)');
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
