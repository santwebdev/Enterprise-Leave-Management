# Email notifications with Brevo

The app sends leave/WFH, shift, account, policy/calendar, balance, and attendance notifications through Brevo's transactional email API when configured. Email is optional and disabled by default. In-app notifications continue to work with email disabled or while delivery is delayed.

If email is already configured on your Windows laptop, preserve that laptop's `.env`, database, and backups when updating the source. Stop the old server, run `npm.cmd run build` in the updated project, and restart normally. These additional email events use the existing Brevo settings. Test a new assignment or account after restarting; previous notifications are not emailed retroactively.

## Activate email

1. Create a [Brevo account](https://www.brevo.com/) and complete any account activation requirements. Register and verify your sender address and authenticate your sending domain as Brevo requires. See [Brevo's transactional email setup](https://developers.brevo.com/docs/send-a-transactional-email).
2. Generate a Brevo **API key** in the account's SMTP & API settings. An SMTP key will not work with this integration.
3. Add these settings to the application's private `.env` file, replacing the example values locally:

   ```dotenv
   EMAIL_ENABLED=true
   BREVO_API_KEY=your-brevo-api-key
   EMAIL_FROM_ADDRESS=leave@your-company.example
   EMAIL_FROM_NAME=Leave Management
   ```

4. Ensure employee and manager accounts contain their real work email addresses, and that employees have the correct reporting manager. Set `APP_ORIGIN` to the address recipients can open. `localhost` opens the recipient's own computer; for Wi-Fi access use the host's reachable HTTPS address and the TLS configuration in [Windows setup](WINDOWS-SETUP.md).
5. Run `npm run build`, then restart with `npm start` (or use the existing Windows start script). Startup prints `Email notifications: enabled (Brevo)` when the configuration is enabled. This confirms local configuration; it does not verify the API credentials or sender with Brevo.
6. Submit a future leave request with a test employee and check the assigned manager's inbox. Approve or reject it as the manager, then check the employee's inbox. Check spam folders and Brevo's transactional logs if needed. These steps send real emails and change the test employee's leave records.

Also verify a new account welcome message, a future shift assignment and modification, and a leave-balance adjustment. A policy or holiday change notifies the affected active users, so use a separate test database with test addresses when demonstrating announcements.

Keep the API key in `.env` on the server. This file is ignored by Git. The key is never sent to the browser; do not paste it into chat or commit it. This implementation requires no new package dependencies.

Brevo offers a free allowance with sending limits; review the [current free-plan limits](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan) before activating a paid plan. Each recipient consumes one send, so a normal submission followed by a manager decision produces three emails (employee confirmation, manager notification, employee decision).

## Who receives email

| Event | Recipients |
|---|---|
| Employee submits leave or WFH | Employee confirmation and assigned eligible manager; active HR fallback if no eligible manager exists |
| Manager approves or rejects | Employee; other eligible approvers, excluding the person making the decision |
| Automatic approval | Employee and eligible approvers |
| Employee cancels or requests cancellation | Employee and eligible approvers |
| Cancellation decision or HR correction | Employee and other eligible approvers |
| Shift assigned or modified | Employee, including local start/end dates and times and the timezone |
| HR creates an account | New account holder; obtain the temporary password separately from HR |
| HR updates an account or reporting details | Affected active account holder |
| HR resets a password or user changes it | Affected active account holder; no password appears in the email |
| HR adjusts leave balance | Affected employee |
| HR changes a policy or allowances | Active employees using that effective policy, excluding the editing HR user |
| HR removes a department policy override | Active employees in that department, excluding the editing HR user |
| HR adds or removes a holiday | Active employees using that effective calendar, excluding the editing HR user |
| New missing-attendance alert for today or yesterday | Employee and eligible approvers |
| Clock session open longer than 18 hours | Employee and eligible approvers |
| Shift conflict | Scheduler or approver receiving the conflict alert |

Leave emails include the request number, type, dates, full-day/morning/afternoon portion, update message, and a link to sign in. The leave application reason is omitted; decision comments are included in decision updates. Other messages include the event details and application link. Passwords and password hashes are never included.

Company policy announcements exclude employees with department overrides. Holiday announcements follow each employee's effective policy calendar. Unchanged policy saves do not generate another announcement. Older missing-attendance catch-up records remain in-app; only newly detected alerts dated today or yesterday are emailed, using the application timezone. Existing attendance deduplication also prevents repeat emails for the same alert.

Routine sign-ins, sign-outs, clock-in/out actions, report views, empty department creation, unused calendar creation, and shift-template creation do not generate emails. Shift templates trigger an employee email when actually assigned. Initial command-line HR bootstrap/demo seeding does not email welcome messages; HR-created accounts in the application do. Inactive accounts, including accounts just deactivated by HR, are not emailed.

## Delivery and recovery

The server checks a persistent SQLite outbox at startup and every five seconds, processing up to ten messages per batch. A message is queued in the same transaction as the business change and in-app notification. External API calls happen after that transaction, so an unavailable provider does not block business operations. Failed sends retry with increasing delays from one minute to one hour; provider `Retry-After` delays are respected up to 24 hours. Shared authentication, quota, and network failures defer the pending queue. Delivery requires internet access and the host application to stay running and awake.

Pending messages survive restarts. Deactivated recipients are skipped; each send uses the recipient's current account email address. A successful API response marks the message `SENT`, meaning Brevo accepted it; actual inbox delivery can still fail or be filtered. Use Brevo's logs to inspect delivery or bounces. The server logs a safe error such as `Brevo HTTP 401` with the queue ID when a send fails, without printing the key, provider body, or recipient address.

For `401`/`403`, check the API key, sender verification, and account permissions. For `402`/`429`, check credits and sending limits. For network errors, check the host's internet connection and outbound HTTPS access to `api.brevo.com`. After correcting `.env`, restart the application; pending messages retry when their scheduled delay expires.

To pause email, set `EMAIL_ENABLED=false` and restart. Existing pending emails are retained for re-enabling; events created while disabled are not queued or sent retroactively. Old in-app notifications are never converted into emails by the schema upgrade. Backups include the queue and notification text. Restoring a backup can replay messages that were pending in that backup, and a crash or timeout after provider acceptance can cause a duplicate on retry; delivery is not guaranteed exactly once.
