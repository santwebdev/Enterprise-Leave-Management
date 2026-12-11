# Leave Management

A local employee, manager, and HR application implemented from [the project requirements](Enterprise%20Leave%20Management%20System.md). React/Vite/TypeScript, Express, and SQLite run from one repository. The built app serves its interface and API from one Node.js process. Core workflows require no hosting service or external account; optional email delivery uses a Brevo account.

## Included workflows

- Email/password login, HR-created accounts, mandatory temporary-password changes, role permissions, and audit history.
- Annual, Sick, Casual, and WFH requests; full days and morning/afternoon half days; balances and recorded adjustments.
- Manager approval with HR fallback, mandatory rejection comments, cancellations, and HR corrections.
- Automatic approval of valid non-WFH leave strictly after 168 hours, at startup and every minute.
- Company/department policies, working weekdays, holiday calendars, and frozen submitted charges.
- Office/Home clock sessions, pending/approved WFH status, daily/weekly/monthly timesheets, and attendance alerts.
- Persistent missing-attendance catch-up at startup and every minute, including outages longer than 31 days.
- Shift templates, weekly team schedules, overlap protection, overnight work dates, and modification history.
- Monthly reports, daily drill-down, and permission-checked CSV downloads.
- In-app notifications, verified startup/daily online backups, optional second backup destination and retention, restore, and Windows logon startup scripts.
- Optional Brevo emails for leave/WFH, shift assignments and changes, account and password updates, balance adjustments, policy/holiday changes, and attendance alerts, with a persistent retry queue.

See the [feature and acceptance checklist](docs/IMPLEMENTATION.md). Target-host Windows/Wi-Fi checks remain operational handover tasks.

## Windows quick start

Install **Node.js 24 LTS for Windows**, reopen PowerShell, and open this project folder. Node.js 22.12+ is also accepted. Install dependencies on Windows rather than copying `node_modules` from another operating system.

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\scripts\windows\Setup.ps1
.\scripts\windows\Start.ps1
```

Run these commands in the same PowerShell window. The execution-policy setting applies only to that process and resets when the window closes. Run it again in a new window if script execution is blocked.

Setup installs locked dependencies, creates `.env` if absent, builds the app, initializes/upgrades the database, and prompts for the first HR administrator. Password input is hidden. Existing accounts and `.env` are preserved.

Open **http://localhost:3000**. Sign in as HR, create departments/accounts, then open **Policies** and save the company allowances, working weekdays, and holiday calendar before employees apply for leave. There are no default passwords. Keep the server terminal open; Ctrl+C stops it.

Read [Windows setup, HTTPS, backup, and recovery](docs/WINDOWS-SETUP.md) and the [user guide and demonstration walkthrough](docs/USER-GUIDE.md).

To enable email, follow [Brevo email setup](docs/EMAIL-SETUP.md): configure a verified sender and API key in `.env`, set `EMAIL_ENABLED=true`, and restart. Email remains disabled until configured.

## Email notifications

When enabled, Brevo sends transactional emails alongside the existing in-app notifications:

| Event | Email recipients |
|---|---|
| Leave or WFH application | Employee confirmation and assigned manager; eligible active HR users if no eligible manager is assigned |
| Approval or rejection | Employee and other eligible approvers, excluding the person making the decision |
| Automatic leave approval | Employee and eligible approvers |
| Cancellation request, cancellation decision, or HR correction | Employee and the relevant eligible approvers |
| Shift assignment or modification | Assigned employee, with dates, local start/end times, and timezone |
| Account creation or profile/reporting update | Affected active account holder |
| Password reset or password change | Affected active account holder; passwords are never emailed |
| Leave-balance adjustment | Affected employee |
| Policy/allowance update or department override removal | Affected active employees, excluding the editing HR user |
| Holiday added or removed | Active employees using that calendar, excluding the editing HR user |
| Recent missing attendance or a clock session open over 18 hours | Employee and eligible approvers |
| Shift conflict | Approver or scheduler who needs to resolve it |

Leave emails include the request number, leave type, dates, day portion, update message, and application sign-in link. Leave reasons are omitted; decision comments are included in decision updates. Shift emails include local start/end dates and times with the application timezone. Account creation/reset emails direct the employee to obtain their temporary password separately from HR.

Missing-attendance emails cover newly detected alerts for today or yesterday in the application timezone. Older catch-up records remain in-app to avoid sending historical email batches. Inactive recipients are skipped. Routine clock-in/out, login/logout, report views, and unused template/calendar or empty department creation do not send emails. Saving an unchanged policy does not send another policy announcement.

Set these values in the private `.env` file on the host computer:

```dotenv
EMAIL_ENABLED=true
BREVO_API_KEY=your-brevo-api-key
EMAIL_FROM_ADDRESS=your-verified-sender@example.com
EMAIL_FROM_NAME=Leave Management
```

Use a **Brevo API key** and a verified sender address. Set `APP_ORIGIN` to an address recipients can reach, then rebuild and restart the application. The [email setup guide](docs/EMAIL-SETUP.md) covers sender verification, configuration, testing, and troubleshooting. Brevo offers a free plan with sending limits; account setup and applicable provider limits still apply.

Messages are saved in a SQLite outbox with the business transaction and sent in background batches every five seconds. Provider or network failures retry with increasing delays, and pending messages survive restarts. Email delivery requires internet access and the running host application. Email is disabled by default; enabling it does not email historical in-app notifications. Live delivery must be checked with your own credentials and sender account. If email is already configured on another computer, update the source, rebuild, and restart there while preserving its `.env`, database, and backups; no additional email settings are needed for these events.

## Presentation preparation

Use [Presentation questions and answers](docs/PRESENTATION-QA.md) to prepare for a project demonstration or viva. It covers the technology stack, architecture, database, security, leave calculations, email delivery, testing, limitations, and a suggested demonstration sequence.

## Upgrade from the foundation version

1. Stop the old application and create a backup using the old version's backup command.
2. Replace/update the source, preserving `.env`, `data`, `backups`, and certificates.
3. Run `npm.cmd ci` and `npm.cmd run build`, then start normally.
4. The transactional schema migration preserves accounts and existing history. Configure **Policies** after signing in as HR.

Version-one backups are accepted by the restore command and upgraded automatically. Restoring revokes all sessions.

Existing version-two databases also upgrade automatically. The attendance-alert migration preserves accounts, requests, clock records, and existing alerts. On the first run after upgrading, missing-attendance checks backfill from each active employee's account creation date. This can generate historical notifications; subsequent checks resume from saved progress and deduplicate alerts.

Version-three databases upgrade automatically to add the email outbox. Existing notifications are preserved and are not emailed retroactively.

## Development and validation

```text
npm ci
# Copy .env.example to .env using your file manager or shell.
npm run setup
npm run dev
```

Open **http://127.0.0.1:5173** for development. Vite proxies `/api` to port 3000; keep the loopback HTTP settings when using this development command. The built application uses `npm run build` followed by `npm start` on port 3000.

```text
npm run typecheck
npm test
npm run build
```

The integration suite uses temporary databases and covers authorization, CSRF, session lifecycle, balances, holiday/half-day calculations, competing decisions, auto-approval boundaries, cancellation, clocking, shifts, reports, alerts, old backups, and actual server startup catch-up.

Attendance coverage includes multi-year outages, persisted progress across restart, holiday/leave/inactive-period exclusions, overnight grace periods, duplicate prevention, and rollback of progress when notifications fail. Recent dates are rechecked for leave/calendar corrections; normal attendance API queries remain limited to 367 days per request.

Backup tests also cover committed WAL data, verified secondary copies, retention boundaries, failed copies, invalid snapshots, and preserving recovery points during restore.

Email tests use a mocked Brevo transport and cover leave/shift/account events, password secrecy, balance updates, department/calendar audience selection, attendance deduplication and historical exclusions, opt-in configuration, transaction rollback, HTML escaping, provider/network failures, retry delays, overlapping batches, shutdown, and migration/restart recovery. They do not send real emails.

Browser acceptance tests run the built application with a separate temporary database:

```text
npx playwright install chromium
npm run test:e2e
```

Alternatively, use installed Chrome by setting `PLAYWRIGHT_CHANNEL=chrome` in the environment before `npm run test:e2e` (`$env:PLAYWRIGHT_CHANNEL = 'chrome'` in PowerShell). Tests cover HR, manager, and employee workflows and a phone viewport. They do not touch the application database. Screenshots/traces are written to ignored `test-results` folders.

GitHub Actions is configured for Windows/Ubuntu integration checks on Node 22/24, PowerShell parsing, Windows startup-task registration/removal (including paths with spaces), and Chromium browser tests on Ubuntu. It runs when the source is pushed to GitHub; local results do not imply those remote checks have run.

## Backup and startup options

Backups are checked for SQLite integrity and published as complete files only after verification. Set `BACKUP_COPY_DIR` in `.env` to an **existing private directory on a separate disk** to keep a second verified copy. A missing destination reports failure, keeps the local snapshot, and skips retention cleanup.

`BACKUP_RETENTION_DAYS=0` keeps all snapshots by default. Set a positive number, for example `30`, to remove older application snapshots from both destinations after a successful backup. Manual files with other names are preserved. Restore creates a pre-restore snapshot with retention disabled. Choose the retention period, destination, and maintenance owner before handover.

On Windows, optional logon startup can be installed after setup and an interactive startup check:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Install-Startup.ps1
```

This registers a task for the current Windows user, starts at their next logon, and writes transcripts to `logs/`. It requires that user to remain logged in and the host to stay awake. Use `Remove-Startup.ps1` to remove it after stopping the application. Both scripts support `-WhatIf`. See the [Windows guide](docs/WINDOWS-SETUP.md) for operation and recovery.

## Optional demonstration accounts

Use an **empty separate database**, then start with the same environment:

```powershell
$env:DATABASE_PATH = '.\data\demo.sqlite'
npm.cmd run demo
npm.cmd start
```

Choose the temporary password when prompted. The command creates `hr@example.test`, `manager@example.test`, and `employee@example.test`; each must change its password on first sign-in. The HR user then configures allowances in **Policies**. Demo seeding refuses an existing account database. Close that terminal or remove the `DATABASE_PATH` override to return to the normal database.

## Structure and data

| Path | Purpose |
|---|---|
| `src/` | Login, administration, and workflow screens |
| `server/` | API, business rules, schema migrations, background checks, and backup/restore |
| `scripts/windows/` | Setup, start, backup, restore, and logon startup PowerShell scripts |
| `tests/` | Integration, recovery, and browser acceptance tests |
| `docs/` | Windows and email setup, user guide, presentation Q&A, and acceptance checklist |
| `data/` | Private runtime SQLite files, ignored by Git |
| `backups/` | Default runtime backup destination, ignored by Git |
| `logs/` | Optional Windows startup transcripts, ignored by Git |

Keep the project, database, backups, and TLS private keys accessible only to the host user and authorized administrators. Users access the website rather than the database file. Backups contain employee data and password hashes. Runtime assets and fonts are local; internet access is needed for initial dependency installation and optional email delivery. Core application workflows run locally.

Git excludes local environment overrides, SQLite databases and sidecars, private certificates, generated output, editor/cache files, and the local `scripts/reports/` academic report workspace. Keep application source, the dependency lockfile, `.env.example`, tests, Windows scripts, and project documentation in version control.
