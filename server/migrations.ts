import type { Db } from './database.js';

export const schemaVersion = 4;
export function migrateWorkflows(db: Db) {
  if ((db.pragma('user_version', { simple: true }) as number) < 2) db.transaction(() => db.exec(`
    CREATE TABLE leave_types (code TEXT PRIMARY KEY, name TEXT NOT NULL, manual_only INTEGER NOT NULL);
    INSERT INTO leave_types VALUES ('ANNUAL','Annual leave',0),('SICK','Sick leave',0),('CASUAL','Casual leave',0),('WFH','Work from home',1);
    CREATE TABLE holiday_calendars (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    INSERT INTO holiday_calendars VALUES (1,'Company calendar');
    CREATE TABLE policies (
      id INTEGER PRIMARY KEY, department_id INTEGER REFERENCES departments(id),
      calendar_id INTEGER NOT NULL REFERENCES holiday_calendars(id),
      weekdays TEXT NOT NULL DEFAULT '[1,2,3,4,5]', configured INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX policy_department ON policies(COALESCE(department_id,0));
    INSERT INTO policies(id,department_id,calendar_id) VALUES (1,NULL,1);
    CREATE TABLE policy_allowances (
      policy_id INTEGER NOT NULL REFERENCES policies(id), type TEXT NOT NULL REFERENCES leave_types(code),
      days REAL NOT NULL CHECK(days>=0 AND days*2=CAST(days*2 AS INTEGER)), PRIMARY KEY(policy_id,type)
    );
    CREATE TABLE holidays (
      id INTEGER PRIMARY KEY, calendar_id INTEGER NOT NULL REFERENCES holiday_calendars(id),
      date TEXT NOT NULL, name TEXT NOT NULL, UNIQUE(calendar_id,date)
    );
    CREATE TABLE leave_accounts (
      employee_id INTEGER NOT NULL REFERENCES employees(id), year INTEGER NOT NULL,
      type TEXT NOT NULL REFERENCES leave_types(code), allocation REAL NOT NULL CHECK(allocation>=0),
      PRIMARY KEY(employee_id,year,type)
    );
    CREATE TABLE balance_adjustments (
      id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id), year INTEGER NOT NULL,
      type TEXT NOT NULL REFERENCES leave_types(code), days REAL NOT NULL, reason TEXT NOT NULL,
      actor_id INTEGER NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL
    );
    CREATE TABLE requests (
      id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id),
      type TEXT NOT NULL REFERENCES leave_types(code), start_date TEXT NOT NULL, end_date TEXT NOT NULL,
      portion TEXT NOT NULL CHECK(portion IN ('FULL','AM','PM')), reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PENDING','APPROVED','REJECTED','CANCEL_PENDING','CANCELLED')),
      created_at TEXT NOT NULL, approval_due_at TEXT NOT NULL, decided_at TEXT,
      decided_by INTEGER REFERENCES employees(id), decision_comment TEXT, cancellation_reason TEXT
    );
    CREATE INDEX requests_employee_dates ON requests(employee_id,start_date,end_date,status);
    CREATE INDEX requests_due ON requests(status,approval_due_at);
    CREATE TABLE request_days (
      request_id INTEGER NOT NULL REFERENCES requests(id), date TEXT NOT NULL, year INTEGER NOT NULL,
      units REAL NOT NULL CHECK(units IN (0.5,1)), slot INTEGER NOT NULL CHECK(slot IN (1,2,3)),
      PRIMARY KEY(request_id,date)
    );
    CREATE INDEX request_days_date ON request_days(date,request_id);
    CREATE TABLE shift_templates (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, start_time TEXT NOT NULL, end_time TEXT NOT NULL
    );
    CREATE TABLE shift_assignments (
      id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id),
      template_id INTEGER NOT NULL REFERENCES shift_templates(id), date TEXT NOT NULL,
      name TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL,
      previous_id INTEGER REFERENCES shift_assignments(id), superseded_at TEXT,
      actor_id INTEGER NOT NULL REFERENCES employees(id), reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX shifts_dates ON shift_assignments(employee_id,date,superseded_at);
    CREATE TABLE attendance (
      id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id), date TEXT NOT NULL,
      location TEXT NOT NULL CHECK(location IN ('OFFICE','HOME')), UNIQUE(employee_id,date)
    );
    CREATE TABLE clock_events (
      id INTEGER PRIMARY KEY, attendance_id INTEGER NOT NULL REFERENCES attendance(id),
      employee_id INTEGER NOT NULL REFERENCES employees(id), location TEXT NOT NULL CHECK(location IN ('OFFICE','HOME')),
      clock_in TEXT NOT NULL, clock_out TEXT
    );
    CREATE UNIQUE INDEX one_open_clock ON clock_events(employee_id) WHERE clock_out IS NULL;
    CREATE INDEX attendance_dates ON attendance(date,employee_id);
    CREATE TABLE exception_alerts (
      employee_id INTEGER NOT NULL REFERENCES employees(id), date TEXT NOT NULL, kind TEXT NOT NULL,
      PRIMARY KEY(employee_id,date,kind)
    );
    PRAGMA user_version=2;
  `))();
  if ((db.pragma('user_version', { simple: true }) as number) < 3) db.transaction(() => db.exec(`
    CREATE TABLE attendance_alert_progress (
      employee_id INTEGER PRIMARY KEY REFERENCES employees(id),
      checked_through TEXT NOT NULL
    );
    PRAGMA user_version=3;
  `))();
  if ((db.pragma('user_version', { simple: true }) as number) < 4) db.transaction(() => db.exec(`
    CREATE TABLE email_outbox (
      id TEXT PRIMARY KEY,
      notification_id INTEGER NOT NULL UNIQUE REFERENCES notifications(id),
      subject TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENT','SKIPPED')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT, last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX email_outbox_pending ON email_outbox(status,next_attempt_at);
    PRAGMA user_version=4;
  `))();
}
