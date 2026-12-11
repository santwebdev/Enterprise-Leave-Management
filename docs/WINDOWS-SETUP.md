# Windows setup and recovery

## 1. Prepare the computer

Use Windows 10/11 with an installed supported Node.js version. **Node.js 24 LTS** is the recommended project baseline; Node.js 22.12+ is also accepted. Download the Windows `.msi` installer from [Node.js](https://nodejs.org/en/download), include npm, and reopen PowerShell after installation.

Place the source in a local folder such as `C:\LeaveManagement`. Paths containing spaces are supported. Avoid OneDrive/network synchronization for the live SQLite database. Use a local disk and access the app through the browser.

```powershell
Set-Location 'C:\LeaveManagement'
node.exe --version
npm.cmd --version
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\scripts\windows\Setup.ps1
```

Run the execution-policy command before `Setup.ps1` in the same PowerShell window. This addresses script execution being blocked during setup. `-Scope Process` applies only to the current PowerShell process and resets when the window closes; it does not change the machine-wide policy. On managed computers, follow the organization’s script policy; the same operations can be run manually with `npm.cmd ci`, `npm.cmd run build`, and `npm.cmd run setup` after copying `.env.example` to `.env`.

Setup prompts for the first HR administrator’s name, email, password, and password confirmation. Choose at least 12 characters. There is no default administrator password or public registration. On subsequent setup runs, an existing active HR account is preserved.

`better-sqlite3` and Argon2 include native modules. Always run `npm ci` on the Windows host. If npm cannot obtain a prebuilt binary, first confirm you are using Node 24 x64 on Windows x64. Source compilation may require Python and Visual Studio Build Tools with the Desktop development with C++ workload; see the [better-sqlite3 troubleshooting guide](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md) and [Argon2 installation instructions](https://github.com/ranisalt/node-argon2#prebuilt-binaries).

## 2. Start locally

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\scripts\windows\Start.ps1
```

Open **http://localhost:3000**. Use the HR account to create departments and employee accounts. Other computers cannot access the default loopback binding. Keep the terminal and host computer running; sleeping or turning off the host interrupts access.

Press **Ctrl+C** to stop. Start again with `Start.ps1`; SQLite preserves data. After changing source, stop the app, run `npm.cmd run build`, and start it again. After dependency changes, run `npm.cmd ci` before rebuilding.

### Optional startup at logon

After testing `Start.ps1` interactively, stop the application and register startup for your current Windows account:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Install-Startup.ps1 -WhatIf
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Install-Startup.ps1
```

The script creates a Task Scheduler task named `LeaveManagement-<installation hash>` with a current-user logon trigger, limited privileges, the project working directory, and quoted paths. It does not store a password or start the task immediately. Existing tasks are not overwritten. Tasks have no execution time limit and ignore duplicate task launches. The application database lock also prevents a second application process from using the same database.

At the next logon, the task runs `Start.ps1 -LogToFile`; transcripts go to `logs/startup-*.log`. The account must stay logged in and the host must stay awake. The task uses the host's PowerShell execution policy; ensure the scripts are permitted by your organization. This is a logon task, so it does not provide access before someone signs in. Keep the installation at the same path; remove and reinstall the task before moving it.

Verify the application opens after signing out/in, then check the transcript for startup and backup results. Stop the app with **Ctrl+C in its PowerShell window** before restoring or removing startup. Do not use Task Scheduler's **End** for routine shutdown; forced termination can leave a stale database lock. Once stopped, remove the task with:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Remove-Startup.ps1
```

Removal supports `-WhatIf` and refuses a running task. Disable the task in Task Scheduler before maintenance if it will remain installed. Protect and periodically clear startup logs; database snapshot retention does not apply to transcripts.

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
| `BACKUP_COPY_DIR` | Empty disables copying; otherwise an existing private directory on a separate disk |
| `BACKUP_RETENTION_DAYS` | `0` keeps all snapshots; integer `1`–`3650` deletes older application snapshots after successful backup/copy |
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

The server creates a consistent SQLite online backup at startup and every 24 hours while running. Each snapshot is staged, converted to a self-contained SQLite file, checked with `integrity_check`, and then renamed to its final `leave-<UTC timestamp>-<random suffix>.sqlite` name. It logs success/failure in the server terminal or startup transcript.

For a second copy, first create a private directory on your backup disk, then set, for example:

```dotenv
BACKUP_DIR=./backups
BACKUP_COPY_DIR=E:/LeaveManagementBackups
BACKUP_RETENTION_DAYS=30
```

The second copy uses the same filename and is verified before being published. The copy directory must already exist and must differ from the primary destination. If it is unavailable, the command reports the saved local path, keeps that snapshot, and skips retention. Reconnect the disk and run a backup again. Copies on the same physical drive do not protect against drive failure; the application cannot determine whether two directories are on separate hardware.

Retention is **disabled by default** (`0`). When enabled, cleanup runs after the backup and any configured copy succeed. It removes regular files matching the application's snapshot naming pattern whose embedded UTC timestamp is older than the configured number of days, in both destinations. It preserves the new snapshots, the active database path, unrelated filenames, directories, and symlinks. Keep these destinations dedicated to this installation; move deliberately retained application snapshots elsewhere or rename them. Partial files left by a power loss are not eligible for retention and can be removed after confirming no backup is running.

Before handover, agree the retention period, off-device destination, backup review schedule, and maintenance owner. Monitor free space when retention is disabled. Periodically restore a copy to a separate test database to verify recovery.

Create an additional backup at any time, including while the server runs:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Backup.ps1
```

The command prints the primary backup file path; a configured copy uses the same filename in `BACKUP_COPY_DIR`. Backups use SQLite’s backup API, including committed WAL content; do not copy only the active `.sqlite` file while the server is running. The database includes password hashes, so restrict backup access.

## 6. Restore

1. Stop the app with Ctrl+C and disable any automatic startup task.
2. Run:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Restore.ps1 -BackupFile 'C:\LeaveManagement\backups\leave-EXAMPLE.sqlite'
   ```

3. The command checks integrity/schema, refuses if the server lock exists, stages the restore, saves a pre-restore snapshot of any existing database, restores the backup, and revokes all sessions. Retention is disabled for the pre-restore backup so the chosen source and recovery history are preserved. If a configured second destination is unavailable, restore stops before replacing the current database; reconnect it or temporarily clear `BACKUP_COPY_DIR` while stopped. Keep the original backup until you have verified the result.
4. Start the app, sign in again, and verify employee and department records.

A lock file beside the database prevents simultaneous server/setup/restore operations. If a power loss leaves `data\leave-management.sqlite.lock`, check the PID inside it and use Task Manager to verify the app is stopped **before** deleting that stale lock. Do not delete a live server’s lock. The lock coordinates this application’s tools; close external SQLite editors before a restore.

## 7. Troubleshooting

| Symptom | Action |
|---|---|
| `Setup.ps1 cannot be loaded` or script execution is disabled | Run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned`, then `.\scripts\windows\Setup.ps1` in the same PowerShell window. |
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

Verified on 9 December 2026 in the macOS development workspace: production build and application/test type checks; 38 integration tests; and three Chrome browser acceptance tests covering HR, manager, employee, phone layout, policies, calendars, holidays, balance adjustments, leave/WFH, clocking, shifts, and reports. Backup tests cover verified copies, retention, failed copies, and preservation of recovery points. Attendance tests cover multi-year outages, persisted progress, and transaction rollback. Recovery tests also include restoring a foundation-version backup, upgrading version-two data, and actual startup processing of overdue leave and historical missing attendance. Initial-HR setup, startup backup, and graceful shutdown were checked at the previous milestone.

Native Windows execution, firewall rules, device certificate installation, and Task Scheduler need checking on the target Windows host. The supplied Windows CI matrix can verify dependencies, API workflows, recovery, and script parsing when run in GitHub Actions.

Backup retention, verified second copies, and logon startup scripts have since been added. The current validation and outstanding acceptance/target-host checks are recorded in `docs/IMPLEMENTATION.md`. The new startup task smoke test is configured for Windows CI; it has not been run on this macOS host.

Transport security, input validation, and session choices follow [Express security guidance](https://expressjs.com/en/advanced/best-practice-security/). Backup behavior uses the [better-sqlite3 backup API](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#backupdestination-options---promise).
