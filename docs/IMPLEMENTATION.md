# Implementation checklist

Source: `Enterprise Leave Management System.md`. This increment implements the foundation phase plus Windows setup/recovery. An unchecked item is planned, not working application behavior. The original six-to-eight-week estimate describes the complete system.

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
- [x] Responsive login, profile, people, departments, notifications, audit, and security screens.

## Leave and WFH — next increment

- [ ] Add leave types, policies, department overrides, working weekdays, holiday calendars, and annual allowances.
- [ ] Add annual leave accounts and HR balance adjustments with reasons.
- [ ] Implement full/half-day requests and immutable per-day charges, excluding holidays/nonworking days.
- [ ] Validate overlaps and available balances, reserving pending charges atomically.
- [ ] Implement one-manager approval, HR fallback, and prevention of self-approval.
- [ ] Require rejection comments and implement transactional/idempotent decisions and notifications.
- [ ] Implement automatic leave approval strictly after 168 hours at startup and every minute.
- [ ] Keep WFH on manual approval with a separate quota.
- [ ] Implement pending cancellation, future-approved cancellation approval, and audited HR correction of started leave.
- [ ] Add employee application/history/balance and manager/HR decision screens.
- [ ] Test simultaneous decisions, exact seven-day boundary, restart catch-up, cross-year charges, and cancellation balance restoration.

## Attendance and shifts

- [ ] Clock in/out, clock events, daily/weekly/monthly timesheets, and Office/Home selection.
- [ ] Home remains pending until manual WFH approval; approved WFH still requires attendance.
- [ ] Shift templates, assignments, modification history, team schedules, and conflicts.
- [ ] Associate overnight work with the shift’s starting date.
- [ ] Missing-attendance checks excluding holidays, nonworking days, and approved leave.
- [ ] Attendance exception and shift notification workflows.

## Reporting and full acceptance

- [ ] Monthly organization/team reports and CSV downloads with server-side permissions.
- [ ] Compare reports to underlying request, shift, and clock records.
- [ ] Verify each original requirement through a working screen/workflow.
- [ ] Complete end-to-end demonstrations for employee, manager, and HR roles.

## Operation and handover

- [x] One built Express process serves interface and API.
- [x] Configurable timezone; UTC database timestamps.
- [x] Windows setup/start/backup/restore scripts; paths with spaces supported.
- [x] Default loopback binding and direct HTTPS support for LAN access.
- [x] Startup/daily online SQLite backup and validated restore with pre-restore backup/session revocation.
- [x] Windows setup, recovery, and short user guides.
- [x] Integration tests and Windows/Linux CI configuration.
- [ ] Run the Windows CI workflow and verify first-run PowerShell setup interactively on Windows 11.
- [ ] Verify trusted HTTPS access from a second Wi-Fi device on the target network.
- [ ] Verify host restart/logon behavior and restore a real target-host backup.
- [ ] Agree backup retention, off-device copy location, and maintenance owner.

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
