# Implementation checklist

Source: `Enterprise Leave Management System.md` (identical to the local `scripts/reports/app-Plan.md`). Implementation resumed on 9 December 2026. Core leave/WFH, policy, attendance, shift, and reporting modules were already integrated. Follow-up work adds backup and Windows startup tooling and removes the 31-day limit on attendance-alert catch-up. Checked items are implemented; user acceptance and target-host deployment checks remain open.

## Foundation

- [x] Single repository with React/Vite/TypeScript and Express/TypeScript.
- [x] SQLite schema versioning, foreign keys, unique emails/codes, and indexes.
- [x] Initial HR setup without default credentials; optional sample HR/manager/employee accounts.
- [x] Argon2id password hashes and database-backed, expiring sessions with hashed session tokens.
- [x] HTTP-only cookies, CSRF checks, strict validation, parameterized SQL, and login rate limiting.
- [x] Required password change after temporary-password issuance; session revocation on reset/change.
- [x] Server-side employee-own, manager-direct-team, and HR-organization directory access.
- [x] HR account creation, editing, deactivation/reactivation, and password reset.
- [x] Department creation/assignment and reporting-manager assignment.
- [x] Reporting hierarchy validation and last-active-HR protection.
- [x] Preserve account history; audit login, account, department, and password operations without storing passwords.
- [x] Own notification list/read workflow; welcome notification on account creation.
- [x] Optional Brevo email for leave/WFH, shifts, account/password updates, balance adjustments, affected policy/holiday audiences, and recent attendance exceptions, with transactional outbox, retries, and mocked transport tests. Live delivery requires operator credentials and sender verification; see EMAIL-SETUP.md.
- [x] Responsive login, profile, people, departments, notifications, audit, and security screens.

## Leave and WFH

- [x] Add leave types, policies, department overrides, working weekdays, holiday calendars, and annual allowances.
- [x] Add annual leave accounts and HR balance adjustments with reasons.
- [x] Implement full/half-day requests and immutable per-day charges, excluding holidays/nonworking days.
- [x] Validate overlaps and available balances, reserving pending charges atomically.
- [x] Implement one-manager approval, HR fallback, and prevention of self-approval.
- [x] Require rejection comments and implement transactional/idempotent decisions and notifications.
- [x] Implement automatic leave approval strictly after 168 hours at startup and every minute.
- [x] Keep WFH on manual approval with a separate quota.
- [x] Implement pending cancellation, future-approved cancellation approval, and audited HR correction of started leave.
- [x] Add employee application/history/balance and manager/HR decision screens.
- [x] Test simultaneous decisions, exact seven-day boundary, restart catch-up, cross-year charges, and cancellation balance restoration.

## Attendance and shifts

- [x] Clock in/out, clock events, daily/weekly/monthly timesheets, and Office/Home selection.
- [x] Home remains pending until manual WFH approval; approved WFH still requires attendance.
- [x] Shift templates, assignments, modification history, team schedules, and conflicts.
- [x] Associate overnight work with the shift’s starting date.
- [x] Missing-attendance checks excluding holidays, nonworking days, and approved leave.
- [x] Persist per-employee attendance-alert progress and catch up historical missing workdays after long outages, with atomic notifications and deduplication.
- [x] Preserve recent-date rechecks for leave/calendar corrections and overnight grace periods; migrate version-two databases without losing existing records.
- [x] Attendance exception and shift notification workflows.

## Reporting and full acceptance

- [x] Monthly organization/team reports and CSV downloads with server-side permissions.
- [x] Compare reports to underlying request, shift, and clock records.
- [ ] Complete the user’s final acceptance review against the original requirements.
- [x] Complete end-to-end demonstrations for employee, manager, and HR roles.

## Operation and handover

- [x] One built Express process serves interface and API.
- [x] Configurable timezone; UTC database timestamps.
- [x] Windows setup/start/backup/restore scripts; paths with spaces supported.
- [x] Default loopback binding and direct HTTPS support for LAN access.
- [x] Startup/daily online SQLite backup and validated restore with pre-restore backup/session revocation.
- [x] Verify self-contained snapshots before publishing, with an optional verified second destination.
- [x] Optional retention cleanup after successful backup/copy; preserve recovery points during restore.
- [x] Install/remove a current-user Windows logon startup task, with startup transcripts and preview support.
- [x] Add backup failure/retention tests and a Windows CI startup-registration smoke test.
- [x] Windows setup, recovery, and short user guides.
- [x] Integration tests and Windows/Linux CI configuration.
- [ ] Run the Windows CI workflow and verify first-run PowerShell setup interactively on Windows 11.
- [ ] Verify trusted HTTPS access from a second Wi-Fi device on the target network.
- [ ] Verify host restart/logon behavior and restore a real target-host backup.
- [ ] Configure the agreed backup retention, off-device copy location, and maintenance owner on the target host.

## API implemented now

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/health` | Health status only |
| POST | `/api/auth/login` | Rate-limited email/password authentication |
| GET | `/api/auth/me` | Current account and CSRF token |
| POST | `/api/auth/logout` | Current session, CSRF required |
| POST | `/api/auth/password` | Current password + new password, CSRF required |
| GET | `/api/employees` | Own record / own + direct team / organization by role |
| GET | `/api/departments` | Signed-in users |
| GET | `/api/notifications` | Own latest 100 notifications |
| POST | `/api/notifications/:id/read` | Owner, CSRF required |
| POST | `/api/admin/departments` | HR, CSRF required |
| POST | `/api/admin/employees` | HR, CSRF required |
| PATCH | `/api/admin/employees/:id` | HR, CSRF required |
| POST | `/api/admin/employees/:id/reset-password` | HR, CSRF required |
| GET | `/api/admin/audit` | HR, latest 200 events |

Accounts with a temporary password can only read their identity, change their password, or sign out. Roles are read from the active database account on each request. Sessions have an absolute configurable expiry; a restart does not invalidate unexpired sessions, while restore does.

## Added workflow API

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/configuration` | Policies, calendars, holidays, shift templates, and application date |
| GET | `/api/leave/balances`, `/api/leave/adjustments` | Own/permitted employee balances and adjustment history |
| GET/POST | `/api/leave/requests` | Scoped history and request submission |
| POST | `/api/leave/requests/:id/decision` | Assigned approver decision with no self-approval |
| POST | `/api/leave/requests/:id/cancel` | Employee whole-request cancellation |
| POST | `/api/admin/requests/:id/correct` | Audited HR correction |
| POST/DELETE | `/api/admin/policies`, `/api/admin/policies/:id` | Save policy or remove department override |
| POST | `/api/admin/calendars`, `/api/admin/holidays` | Create calendars and holidays |
| DELETE | `/api/admin/holidays/:id` | Remove holiday with audit record |
| POST | `/api/admin/balance-adjustments` | Reasoned HR adjustment |
| GET/POST | `/api/shifts` | Scoped schedules and assignment |
| PUT | `/api/shifts/:id` | Create a replacement version, preserving history |
| POST | `/api/shifts/templates` | Manager/HR shift templates |
| GET | `/api/attendance` | Scoped timesheets, running session, and missing dates |
| POST | `/api/attendance/clock-in`, `/api/attendance/clock-out` | Current employee’s clock events |
| GET | `/api/reports/monthly`, `/api/reports/monthly.csv` | Scoped monthly reports, daily details, and CSV |

## Current validation and handover

- Previous milestone: production build/type checks, 28 integration tests, and three Chrome browser acceptance tests passed.
- Backup work adds six automated backup/configuration tests and extends restore coverage to preserve an expired source snapshot when retention is configured. Attendance work adds four regression tests for long-outage catch-up, atomic progress, recent-date rechecks, and version-two migration, and extends the real-server startup check to historical attendance.
- Validated on 9 December 2026: production build and type checks and all 38 integration tests passed on macOS. The three Chrome browser acceptance tests also passed. API/browser checks required loopback access outside the restricted sandbox.
- Windows CI now checks task registration, quoted paths with spaces, limited interactive identity, preview behavior, duplicate protection, and task removal without launching the app. It still needs to run remotely.
- Review the user guide’s demonstration walkthrough with the user for final acceptance.
- Validate first setup, LAN HTTPS, logon startup, and restore on the intended Windows computer. These cannot be verified on this macOS host.
- Configure retention and the separate backup destination, assign the maintenance owner, and test a real off-device restore.
- Git excludes the unrelated local academic report generator under `scripts/reports/`, environment overrides, private database/certificate files, generated output, and local caches. The local report files are preserved.
