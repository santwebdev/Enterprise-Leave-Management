# Leave Management

Implementation started from [the requirements](Enterprise%20Leave%20Management%20System.md). This first increment delivers the foundation phase and Windows operating scripts. Leave requests, attendance, shifts, balances, and reports are still to be implemented; see [the feature checklist](docs/IMPLEMENTATION.md).

React + Vite + TypeScript, Express, and a local SQLite database using `better-sqlite3`. The built application runs as one Node.js process and serves the interface and API together. No hosting service or external account is required. Runtime assets are served locally, including system fonts.

## Windows quick start

Install **Node.js 24 LTS for Windows**, reopen PowerShell, and open this project folder. Node.js 22.12+ is also supported by the scripts. Install dependencies on Windows; do not copy `node_modules` from another operating system.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Setup.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Start.ps1
```

Setup installs the locked dependencies, creates `.env` if absent, builds the app, initializes the database, and asks you to create your first HR administrator. Password input is hidden. Existing accounts and `.env` are preserved on repeated setup.

Open **http://localhost:3000** and sign in with the HR credentials you chose. Keep the server terminal open. Press Ctrl+C to stop it before restoring or changing the installation.

See [Windows setup and recovery](docs/WINDOWS-SETUP.md) for Wi-Fi HTTPS, backups, restore, firewall configuration, and troubleshooting. See [the user guide](docs/USER-GUIDE.md) for account administration.

## Development

```text
npm ci
# Copy .env.example to .env using your file manager or shell.
npm run setup
npm run dev
```

Open **http://127.0.0.1:5173** for development. Vite proxies `/api` to port 3000. Keep the default loopback HTTP configuration for development; the HTTPS instructions apply to the built application. `npm run build` produces `dist/client` and `dist/server`; `npm start` serves both on port 3000.

```text
npm run typecheck
npm test
npm run build
```

Integration tests cover login, session rotation/expiry, CSRF, employee and manager permissions, HR administration, last-HR protection, reporting hierarchy, deactivation, notifications, rate limiting, persistence, and backup/restore. Tests use temporary databases rather than application data. The GitHub Actions configuration runs build/tests on Windows and Ubuntu with Node 22 and 24, and checks PowerShell parsing. These jobs run when this source is pushed to GitHub; adding the workflow does not mean those remote checks have already run.

## Optional demonstration data

Use an **empty, separate database**, set before running the following command, then start the app with that same environment:

```powershell
$env:DATABASE_PATH = '.\data\demo.sqlite'
npm.cmd run demo
npm.cmd start
```

The command prompts for a temporary password and creates `hr@example.test`, `manager@example.test`, and `employee@example.test`. Each account must change its password at first sign-in. It refuses to seed a database that contains accounts. Close that terminal or remove the `DATABASE_PATH` environment variable to return to the normal database.

## Layout

| Path | Purpose |
|---|---|
| `src/` | Responsive role-aware interface |
| `server/` | API, authentication, schema migration, backup/restore CLI |
| `scripts/windows/` | Setup, start, backup, and restore PowerShell scripts |
| `tests/` | Integration and recovery tests |
| `docs/` | Windows guide, user guide, and remaining feature checklist |
| `data/` | Private SQLite files, generated at runtime and ignored by Git |
| `backups/` | Default backup destination, generated at runtime and ignored by Git |

Keep the entire application folder accessible only to the Windows host account and authorized administrators. Users access the website rather than opening the database file. Backups contain employee information and password hashes and need the same access restrictions.
