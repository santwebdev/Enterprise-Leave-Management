# Windows setup and recovery

## 1. Prepare the computer

Use Windows 10/11 with an installed supported Node.js version. **Node.js 24 LTS** is the recommended project baseline; Node.js 22.12+ is also accepted. Download the Windows `.msi` installer from [Node.js](https://nodejs.org/en/download), include npm, and reopen PowerShell after installation.

Place the source in a local folder such as `C:\LeaveManagement`. Paths containing spaces are supported. Avoid OneDrive/network synchronization for the live SQLite database. Use a local disk and access the app through the browser.

```powershell
Set-Location 'C:\LeaveManagement'
node.exe --version
npm.cmd --version
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Setup.ps1
```

The execution-policy argument applies to that PowerShell process. It does not change the machine-wide policy. On managed computers, follow the organization’s script policy; the same operations can be run manually with `npm.cmd ci`, `npm.cmd run build`, and `npm.cmd run setup` after copying `.env.example` to `.env`.

Setup prompts for the first HR administrator’s name, email, password, and password confirmation. Choose at least 12 characters. There is no default administrator password or public registration. On subsequent setup runs, an existing active HR account is preserved.

`better-sqlite3` and Argon2 include native modules. Always run `npm ci` on the Windows host. If npm cannot obtain a prebuilt binary, first confirm you are using Node 24 x64 on Windows x64. Source compilation may require Python and Visual Studio Build Tools with the Desktop development with C++ workload; see the [better-sqlite3 troubleshooting guide](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md) and [Argon2 installation instructions](https://github.com/ranisalt/node-argon2#prebuilt-binaries).

## 2. Start locally

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Start.ps1
```

Open **http://localhost:3000**. Use the HR account to create departments and employee accounts. Other computers cannot access the default loopback binding. Keep the terminal and host computer running; sleeping or turning off the host interrupts access.

Press **Ctrl+C** to stop. Start again with `Start.ps1`; SQLite preserves data. After changing source, stop the app, run `npm.cmd run build`, and start it again. After dependency changes, run `npm.cmd ci` before rebuilding.

If using Windows Task Scheduler for startup, configure a task under the same Windows user, triggered at logon. The program is `powershell.exe`, arguments are `-NoProfile -File "C:\LeaveManagement\scripts\windows\Start.ps1"`, and “Start in” is the project directory. Test the script interactively first. Disable that task before restoring. Automatic service installation is not included in this increment.

## 3. Settings

Edit `.env` while the app is stopped. Relative file paths resolve from the project directory. Prefer forward slashes inside `.env` Windows paths, for example `DATABASE_PATH=C:/LeaveManagement/data/leave-management.sqlite`.

| Setting | Default / behavior |
|---|---|
| `HOST` | `127.0.0.1`; requires HTTPS for a non-loopback binding |
| `PORT` | `3000` |
| `APP_ORIGIN` | `http://localhost:3000`; exact browser origin, no trailing slash |
| `APP_TIMEZONE` | `Asia/Kolkata`; display timezone; timestamps use UTC |
| `DATABASE_PATH` | `./data/leave-management.sqlite` |
| `BACKUP_DIR` | `./backups`; may point to an existing backup drive |
| `SESSION_HOURS` | `8`; absolute session lifetime, maximum 24 |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | Both empty for local HTTP, both supplied for HTTPS |

The application reads environment variables as overrides to `.env`. Keep database and backup paths outside `dist/client`, `public`, or any web-served folder. Do not expose port 5173 to the network.

## 4. Optional Wi-Fi access over HTTPS

Use locally trusted certificates for other devices, as required by the specification. A local certificate tool such as [mkcert](https://github.com/FiloSottile/mkcert) can issue a certificate containing the host computer’s LAN IP and hostname.

1. Give the host a stable LAN IP or DHCP reservation, for example `192.168.1.50`.
2. Install mkcert from its official instructions. On the host, run `mkcert -install` and create a `certs` directory inside the project.
3. Generate a certificate for every name clients will use:

   ```powershell
   mkcert -cert-file certs/localhost.pem -key-file certs/localhost-key.pem localhost 127.0.0.1 192.168.1.50
   ```

4. Install **only the public root CA certificate** as trusted on each client device according to its operating-system instructions. Never share the root CA private key or the server private key.
5. Set the following `.env` values, substituting the real LAN IP:

   ```dotenv
   HOST=0.0.0.0
   PORT=3000
   APP_ORIGIN=https://192.168.1.50:3000
   TLS_CERT_PATH=./certs/localhost.pem
   TLS_KEY_PATH=./certs/localhost-key.pem
   ```

6. Allow inbound TCP 3000 in Windows Defender Firewall **for Private networks only**. In an elevated PowerShell, if authorized to manage that host:

   ```powershell
   New-NetFirewallRule -DisplayName 'Leave Management LAN' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Profile Private -RemoteAddress LocalSubnet
   ```

7. Start the app and use **https://192.168.1.50:3000** on the host and client devices. Use this same canonical origin for sign-in and changes; other origins are rejected. Confirm the browser trusts the certificate before logging in.

Cookies are HTTP-only, SameSite Strict, and Secure when TLS is enabled. The application terminates TLS itself; no reverse proxy is assumed. Do not configure router port forwarding. This implementation is intended for the local/Wi-Fi deployment in the requirements.

## 5. Backups

The server creates a consistent SQLite online backup at startup and every 24 hours while running. It logs success/failure in the server terminal. There is no backup retention cleanup yet: monitor free space and copy validated snapshots to a separate disk. Backups on the same drive do not protect against drive failure.

Create an additional backup at any time, including while the server runs:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Backup.ps1
```

The command prints the backup file path. `BACKUP_DIR` chooses its destination. Backups use SQLite’s backup API, including committed WAL content; do not copy only the active `.sqlite` file while the server is running. The database includes password hashes, so restrict backup access.

## 6. Restore

1. Stop the app with Ctrl+C and disable any automatic startup task.
2. Run:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Restore.ps1 -BackupFile 'C:\LeaveManagement\backups\leave-EXAMPLE.sqlite'
   ```

3. The command checks integrity/schema, refuses if the server lock exists, stages the restore, saves a pre-restore snapshot of any existing database, restores the backup, and revokes all sessions. Keep the original backup until you have verified the result.
4. Start the app, sign in again, and verify employee and department records.

A lock file beside the database prevents simultaneous server/setup/restore operations. If a power loss leaves `data\leave-management.sqlite.lock`, check the PID inside it and use Task Manager to verify the app is stopped **before** deleting that stale lock. Do not delete a live server’s lock. The lock coordinates this application’s tools; close external SQLite editors before a restore.

## 7. Troubleshooting

| Symptom | Action |
|---|---|
| `npm.ps1 cannot be loaded` | Use `npm.cmd`; the included scripts already do. |
| Node not found after installation | Close and reopen the terminal to refresh PATH. |
| `EADDRINUSE` | Stop the other server or change `PORT` and `APP_ORIGIN` together. |
| Origin rejected | Use exactly the address in `APP_ORIGIN`; restart after editing `.env`. |
| Sign-in does not persist over Wi-Fi | Use the trusted HTTPS URL and verify certificate names. |
| Native module load failure | Remove copied dependencies by running `npm.cmd ci` on the host using the supported Node version. |
| Permission denied creating database/backups | Give the host user write access to those local folders; choose a writable backup location. |
| Database lock exists | Stop the app. After a crash, inspect the PID and remove only a stale lock. |
| Forgot password | Another HR user can issue a temporary password from People. Keep a second HR account for recovery. No unauthenticated recovery endpoint is included. |

## Verification status

Verified in the macOS development workspace: production build and application/test type checks; 28 integration tests; and three Chrome browser acceptance tests covering HR, manager, employee, phone layout, policies, calendars, holidays, balance adjustments, leave/WFH, clocking, shifts, and reports. Recovery tests include restoring a foundation-version backup into the expanded schema and actual startup processing of overdue leave. Initial-HR setup, startup backup, and graceful shutdown have also been checked.

Native Windows execution, firewall rules, device certificate installation, and Task Scheduler need checking on the target Windows host. The supplied Windows CI matrix can verify dependencies, API workflows, recovery, and script parsing when run in GitHub Actions.

Work is paused at the user’s request. The modules already started are integrated and tested; final user acceptance and target-host deployment checks are the resume point in `docs/IMPLEMENTATION.md`.

Transport security, input validation, and session choices follow [Express security guidance](https://expressjs.com/en/advanced/best-practice-security/). Backup behavior uses the [better-sqlite3 backup API](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#backupdestination-options---promise).
