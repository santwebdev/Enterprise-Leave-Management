# Leave Management

A local employee, manager, and HR application implemented from [the project requirements](Enterprise%20Leave%20Management%20System.md). React/Vite/TypeScript, Express, and SQLite run from one repository. The built app serves its interface and API from one Node.js process; no hosting service or external account is required.

## Included workflows

- Email/password login, HR-created accounts, mandatory temporary-password changes, role permissions, and audit history.
- Annual, Sick, Casual, and WFH requests; full days and morning/afternoon half days; balances and recorded adjustments.
- Manager approval with HR fallback, mandatory rejection comments, cancellations, and HR corrections.
- Automatic approval of valid non-WFH leave strictly after 168 hours, at startup and every minute.
- Company/department policies, working weekdays, holiday calendars, and frozen submitted charges.
- Office/Home clock sessions, pending/approved WFH status, daily/weekly/monthly timesheets, and attendance alerts.
- Shift templates, weekly team schedules, overlap protection, overnight work dates, and modification history.
- Monthly reports, daily drill-down, and permission-checked CSV downloads.
- In-app notifications, startup/daily online backups, restore, and Windows operating scripts.

See the [feature and acceptance checklist](docs/IMPLEMENTATION.md). Target-host Windows/Wi-Fi checks remain operational handover tasks.

## Windows quick start

Install **Node.js 24 LTS for Windows**, reopen PowerShell, and open this project folder. Node.js 22.12+ is also accepted. Install dependencies on Windows rather than copying `node_modules` from another operating system.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Setup.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Start.ps1
```

Setup installs locked dependencies, creates `.env` if absent, builds the app, initializes/upgrades the database, and prompts for the first HR administrator. Password input is hidden. Existing accounts and `.env` are preserved.

Open **http://localhost:3000**. Sign in as HR, create departments/accounts, then open **Policies** and save the company allowances, working weekdays, and holiday calendar before employees apply for leave. There are no default passwords. Keep the server terminal open; Ctrl+C stops it.

Read [Windows setup, HTTPS, backup, and recovery](docs/WINDOWS-SETUP.md) and the [user guide and demonstration walkthrough](docs/USER-GUIDE.md).

## Upgrade from the foundation version

1. Stop the old application and create a backup using the old version's backup command.
2. Replace/update the source, preserving `.env`, `data`, `backups`, and certificates.
3. Run `npm.cmd ci` and `npm.cmd run build`, then start normally.
4. The transactional schema migration preserves accounts and existing history. Configure **Policies** after signing in as HR.

Version-one backups are accepted by the restore command and upgraded automatically. Restoring revokes all sessions.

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

Browser acceptance tests run the built application with a separate temporary database:

```text
npx playwright install chromium
npm run test:e2e
```

Alternatively, use installed Chrome by setting `PLAYWRIGHT_CHANNEL=chrome` in the environment before `npm run test:e2e` (`$env:PLAYWRIGHT_CHANNEL = 'chrome'` in PowerShell). Tests cover HR, manager, and employee workflows and a phone viewport. They do not touch the application database. Screenshots/traces are written to ignored `test-results` folders.

GitHub Actions is configured for Windows/Ubuntu integration checks on Node 22/24, PowerShell parsing, and Chromium browser tests on Ubuntu. It runs when the source is pushed to GitHub; local results do not imply those remote checks have run.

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
| `scripts/windows/` | Setup, start, backup, and restore PowerShell scripts |
| `tests/` | Integration, recovery, and browser acceptance tests |
| `docs/` | Windows guide, user guide, and acceptance checklist |
| `data/` | Private runtime SQLite files, ignored by Git |
| `backups/` | Default runtime backup destination, ignored by Git |

Keep the project, database, backups, and TLS private keys accessible only to the host user and authorized administrators. Users access the website rather than the database file. Backups contain employee data and password hashes. Runtime assets and fonts are local; internet access is needed for initial dependency installation, not normal application use.
