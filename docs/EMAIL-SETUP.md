# Email notifications with Brevo

The app can send leave and WFH notifications through Brevo's transactional email API. Email is optional and disabled by default. In-app notifications continue to work with email disabled or while delivery is delayed.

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

Emails include the request number, type, dates, full-day/morning/afternoon portion, update message, and a link to sign in. The application reason is omitted; decision comments are included in decision updates. Shift conflicts, attendance, account creation, and balance adjustments continue to use in-app notifications only.

## Delivery and recovery

The server checks a persistent SQLite outbox at startup and every five seconds, processing up to ten messages per batch. A message is queued in the same transaction as the leave change and in-app notification. External API calls happen after that transaction, so an unavailable provider does not block leave submissions or decisions. Failed sends retry with increasing delays from one minute to one hour; provider `Retry-After` delays are respected up to 24 hours. Shared authentication, quota, and network failures defer the pending queue. Delivery requires internet access and the host application to stay running and awake.

Pending messages survive restarts. Deactivated recipients are skipped; each send uses the recipient's current account email address. A successful API response marks the message `SENT`, meaning Brevo accepted it; actual inbox delivery can still fail or be filtered. Use Brevo's logs to inspect delivery or bounces. The server logs a safe error such as `Brevo HTTP 401` with the queue ID when a send fails, without printing the key, provider body, or recipient address.

For `401`/`403`, check the API key, sender verification, and account permissions. For `402`/`429`, check credits and sending limits. For network errors, check the host's internet connection and outbound HTTPS access to `api.brevo.com`. After correcting `.env`, restart the application; pending messages retry when their scheduled delay expires.

To pause email, set `EMAIL_ENABLED=false` and restart. Existing pending emails are retained for re-enabling; events created while disabled are not queued or sent retroactively. Old in-app notifications are never converted into emails by the schema upgrade. Backups include the queue and notification text. Restoring a backup can replay messages that were pending in that backup, and a crash or timeout after provider acceptance can cause a duplicate on retry; delivery is not guaranteed exactly once.
