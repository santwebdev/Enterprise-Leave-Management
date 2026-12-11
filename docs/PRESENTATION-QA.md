# Enterprise Leave Management: presentation questions and answers

These answers describe the application implemented in this repository. Use them as speaking notes and adapt the wording to your presentation. Email delivery requires a configured Brevo account; implementation and automated testing do not mean live delivery has been activated.

## Project overview

### 1. What is your project?

This is a web application for managing employee leave, work from home (WFH), attendance, and shifts. Employees submit requests, managers review their team's requests, and HR manages accounts, policies, balances, and organization-wide reports.

### 2. What problem does it solve?

It brings leave requests, approvals, available balances, and attendance records into one place. This reduces manual tracking and gives employees, managers, and HR a shared record of requests and decisions.

### 3. Who are the users?

There are three roles: Employee, Manager, and HR. Employees access their own records. Managers also manage their direct team. HR has organization-wide administration and reporting permissions. Specific actions, such as approving a request, also check the assigned approver.

### 4. What are the main features?

The app provides full-day and half-day leave, WFH requests, manager approvals, leave balances, cancellation, attendance clocking, shift schedules, monthly reports, CSV export, in-app notifications, optional emails, audit logs, and backup/restore.

### 5. How is this different from a spreadsheet?

The application checks rules when a request is submitted, limits access by role, reserves balances, and records approval history. A spreadsheet would require additional manual work or custom automation to enforce these workflows consistently.

## Technologies and architecture

### 6. Which technologies did you use?

| Area | Technology | Purpose |
|---|---|---|
| User interface | React 19, HTML, CSS | Responsive screens and reusable interface components |
| Application language | TypeScript | Type checking for frontend and backend code |
| Frontend tooling | Vite | Development server and production frontend build |
| Backend runtime | Node.js | Runs the application server and background work |
| Web framework | Express 5 | API routes, middleware, and serving the built frontend |
| Database | SQLite through `better-sqlite3` | Persistent relational storage and transactions |
| Input validation | Zod | Checks incoming data and environment settings |
| Password protection | Argon2id through `argon2` | Password hashing and verification |
| HTTP protection | Helmet, `express-rate-limit`, `cookie-parser` | Security headers, login throttling, and cookie handling |
| Email | Brevo transactional API through Node.js `fetch` | Optional notification delivery |
| Automated checks | Node.js test runner, Supertest, Playwright | Business/API tests and browser acceptance tests |
| Configuration and automation | dotenv, PowerShell, GitHub Actions | Environment settings, Windows scripts, and CI |

### 7. Why did you choose React?

React lets the interface be divided into reusable components and updated from application state. That suits interactive forms, approval lists, balance views, and role-dependent screens. The browser calls backend APIs to read and change data.

### 8. Why use TypeScript instead of only JavaScript?

TypeScript helps catch type errors during development, such as passing the wrong value to a function or using an incorrect response shape. It improves maintainability, but runtime validation is still needed because incoming requests are untrusted.

### 9. What is the difference between Node.js and Express?

Node.js is the runtime that executes the server's JavaScript. Express is the web framework running inside Node.js; it defines routes, applies middleware, and handles HTTP requests and responses.

### 10. What does Vite do?

Vite provides the frontend development server and builds optimized frontend assets. During development it forwards `/api` requests to Express. In production, Express serves the built frontend and the API from one application server.

### 11. Explain the architecture.

The browser displays the React interface and sends HTTP requests to the Express API. The backend checks the session, permissions, and business rules before accessing SQLite. When email is enabled, a background worker sends committed outbox messages to Brevo over HTTPS.

```text
Browser: React interface
          |
          | HTTP/HTTPS API requests
          v
Node.js + Express
  | authentication, permissions, validation, business rules
  v
SQLite database
  | leave records, balances, notifications, email outbox
  |
  +-- Background email worker --> Brevo API --> Recipient inbox
```

### 12. Is this a monolithic application or a microservice application?

It is a single deployable application with separate modules for areas such as leave, attendance, shifts, and email. One production Node.js process serves the interface and API and runs scheduled work. This keeps deployment manageable for the intended small-organization use case.

### 13. What is an API? Give an example from this project.

An API is an interface through which the browser requests data or actions from the server. For example, `POST /api/leave/requests` submits a leave request, and `GET /api/leave/balances` retrieves permitted leave balances. Requests and responses generally use JSON.

### 14. Why did you choose SQLite rather than MySQL or PostgreSQL?

SQLite stores relational data in a local file and does not require a separate database server. It supports the transactions and constraints needed for this single-server application. A larger deployment with multiple application instances or heavier concurrent writes would require a fresh database and architecture assessment.

### 15. What are the main database tables?

`employees` stores accounts and reporting relationships; `departments` groups employees. `requests` and `request_days` store leave applications and day-level charges. Policies, holidays, leave accounts, and adjustments support balance calculations. Other tables store attendance, clock events, shifts, sessions, notifications, audit logs, and the email outbox.

### 16. What are primary keys and foreign keys in your application?

A primary key uniquely identifies a row, such as an employee ID. A foreign key links related rows, such as `requests.employee_id` referring to `employees.id`. SQLite foreign-key enforcement helps prevent invalid relationships.

### 17. What is a database transaction, and where do you use it?

A transaction commits a group of related database changes together or rolls them all back. A leave submission records the request, day-level charges, notifications, and any email outbox entries together. This prevents a partially saved workflow if one of those writes fails.

### 18. How do you upgrade the database without deleting existing data?

The application tracks the schema version using SQLite's `user_version`. At startup it applies the required migrations in transactions. For example, the email migration adds an outbox table while preserving existing accounts, requests, and notifications. Backups should be taken before upgrading.

## Authentication and security

### 19. How does login work? Do you use JWT?

The server verifies the email and password, then creates a database-backed session. The browser receives a random session token in an HTTP-only cookie. The database stores a SHA-256 hash of that token and its expiry. This implementation uses server-side sessions rather than JWT authentication.

### 20. How do you store passwords?

Passwords are hashed using Argon2id. During login, the supplied password is verified against the stored hash. Passwords are not stored as readable text, and HR-issued temporary passwords must be changed before accessing business features.

### 21. What is the difference between authentication and authorization?

Authentication establishes who the user is, usually by login. Authorization determines what that user can access or change. For example, a logged-in employee still cannot read another employee's records or approve their own leave.

### 22. Can someone bypass permissions by changing the frontend?

The backend checks permissions on requests, including record ownership, team scope, and approver eligibility. Hiding a frontend button improves usability, but the server is responsible for enforcing access rules.

### 23. What security measures are implemented?

The app uses Argon2id password hashing, expiring sessions, HTTP-only and SameSite cookies, CSRF tokens, origin checks, input validation, parameterized SQL, login rate limiting, and security headers. HTTPS mode uses secure cookies, and the configuration requires TLS for network binding beyond loopback. These controls still require correct host configuration and ongoing maintenance.

### 24. What are CSRF and SQL injection, and how do you address them?

CSRF attempts to make a signed-in user's browser perform an unwanted action. State-changing API calls require a valid CSRF token and pass origin checks. SQL injection attempts to turn input into database commands; parameterized SQL keeps supplied values separate from SQL syntax.

## Leave rules and business logic

### 25. Explain what happens when an employee applies for leave.

The backend validates the dates, applicable policy, working days, overlaps, and available balance. It then saves a pending request and its day-level charges, which reserve balance. The employee and eligible approver receive in-app notifications, and email entries are queued when email is enabled.

### 26. How is the available leave balance calculated?

For each employee, year, and leave type:

```text
Available balance = allocation + adjustments - approved usage - pending reservations
```

Approved leave awaiting cancellation remains charged until cancellation is approved or HR records a correction. WFH uses its own allowance.

### 27. How do half-day leave, weekends, and holidays work?

A full working day uses one day of balance; a morning or afternoon half day uses 0.5. Half-day requests cover one date. Working weekdays and holidays come from the applicable policy, and nonworking dates are excluded. A policy with no chargeable days in the selected range cannot produce a valid request.

### 28. How do you prevent overlapping leave?

The backend compares dates and day portions against pending, approved, and cancellation-pending requests. A full-day request conflicts with either half day, while a morning request and an afternoon request can complement each other. The overlap check applies across leave and WFH requests.

### 29. Who approves leave? What if there is no manager?

The assigned active Manager or HR reporting manager is the eligible approver. If there is no eligible assigned manager, other active HR users become the fallback approvers. Users cannot approve their own requests, and rejection requires a comment.

### 30. How does automatic approval work?

Valid pending non-WFH requests become eligible strictly after 168 hours from submission. Checks run at startup and every minute while the server runs. This means seven elapsed days, not seven working days. WFH always requires manual approval.

### 31. What if the host computer is off when automatic approval becomes due?

No background processing runs while the host is off. At the next startup, the application checks overdue requests and processes those that remain valid. Pending email messages also remain in the database for later delivery.

### 32. What happens when an employee cancels leave?

Cancelling a pending request releases its reservation immediately. Cancelling approved future leave requires approval, and the balance stays charged while that cancellation is pending. Started or completed approved leave requires an audited HR correction by another HR user if the requester is HR.

### 33. How do you prevent the same request being approved twice?

Decision logic runs in a transaction and checks the current request status. Repeating an already applied ordinary final approval or rejection returns the existing result without another balance change or notification. Conflicting decisions are rejected once the request is no longer in a decidable state.

### 34. What happens if a request spans two years or the policy changes later?

Charges are recorded per date and year, so a request spanning December and January uses the corresponding annual accounts. Existing annual allocations stay fixed when policy settings change, and submitted per-day charges remain recorded. HR can make explicit balance adjustments with a reason.

## Email notifications

### 35. Which email service do you use, and who receives emails?

The backend uses Brevo's transactional email API. Submitting leave or WFH queues an employee confirmation and an approver notification. Decisions, automatic approvals, cancellations, and HR corrections also notify the relevant people. The person making a decision is excluded from the additional approver emails. Shift assignments and modifications email the employee with local times and timezone. Account creation/updates, password resets/changes, and balance adjustments notify the affected active account holder without including passwords. Policy and holiday announcements target affected active employees, excluding the editing HR user. Recent missing-attendance and open-clock alerts notify the employee and eligible approvers; older attendance catch-up records remain in-app.

### 36. Is email already activated? What configuration does it need?

The email code is implemented, but it is disabled by default. Activation requires `EMAIL_ENABLED=true`, a Brevo API key, and a verified sender address in the host's private `.env` file. The host also needs internet access, and recipients need real account email addresses. Follow [email setup](EMAIL-SETUP.md) and verify live delivery before presenting it as active.

### 37. Why use an email queue instead of sending during the submission request?

Email depends on an external provider that may be slow or unavailable. The app saves an outbox entry with the leave transaction, then sends it separately. This lets a leave request succeed without waiting for Brevo and preserves pending emails across restarts. The queue uses SQLite, so no separate Redis or message-broker service is required.

### 38. What happens if email sending fails? Can duplicates occur?

The worker retries failed sends with increasing delays and respects supported provider retry delays. In-app notifications remain available. If the provider accepts a message but the app crashes before recording success, a retry can send a duplicate. Provider acceptance also does not guarantee inbox delivery; Brevo logs are needed to inspect delivery or bounces.

### 39. Is the email service free, and how do you protect its API key?

Brevo offers a free plan with usage limits; the account's current limits and required features determine whether payment is needed. The key stays in the server's private `.env`, which is excluded from Git, and is used only by the backend. It is not sent to the browser. The setup guide links to the provider's current plan information.

## Attendance, reports, and operations

### 40. How do attendance and WFH differ?

WFH approval gives permission to work from home; attendance records when work was clocked. Employees choose Office or Home while clocking in and out. Approved WFH still requires attendance, and Home attendance remains pending until the associated WFH request is approved.

### 41. How do you handle shifts and missing attendance?

Managers and HR can define shift templates and assign or modify schedules. The app checks overlaps and leave conflicts and preserves shift modification history. Missing-attendance checks consider working days, holidays, approved leave, employment history, and overnight grace periods. Saved progress lets the checks catch up after outages without recreating the same alerts.

### 42. What reports are available?

Monthly reports show expected working days, clocked days and minutes, approved leave, approved WFH, missing attendance, and open sessions, with daily details and CSV export. Employees see their own records; managers and HR receive the broader scope permitted by their roles.

### 43. How do backup and restore work?

The running server creates online SQLite backups at startup and daily, verifies snapshots, and can copy them to a second configured destination. Retention is optional. Restore requires the server to be stopped, validates the backup, creates a recovery snapshot when replacing a database, upgrades older supported schemas, and revokes restored sessions.

### 44. How do you test the application?

Node.js tests check business rules and database behavior, Supertest checks HTTP APIs, and Playwright covers browser workflows. Coverage includes permissions, leave balances, decisions, cancellations, attendance, backups, migration, and email retries. Email tests also verify shift details, account/password messages without credentials, and policy/calendar audience selection. Email tests mock Brevo, so they do not send real messages. The integration suite currently contains 56 tests; live email and target-host deployment need separate checks.

### 45. How is the application deployed, and what are its limitations?

After building, one Node.js server serves the frontend and API from the host computer. Windows scripts support setup, start, backup, restore, and optional startup at user logon. The host must stay on and awake. This is intended for a small organization or demonstration; multiple application instances, high availability, large-scale load, and target-network deployment require further work and validation.

### 46. What future improvements would you propose?

Possible improvements include organizational single sign-on, configurable email preferences, an administrator delivery-status screen, calendar integration, more flexible approval chains, and managed hosting. Larger deployments could assess PostgreSQL and a separate background worker. These are proposals, not claims about current features.

## Suggested presentation and demonstration sequence

1. Introduce the problem, users, and technology table.
2. Explain the browser, API, database, and email flow using the architecture diagram.
3. As HR, show configured policies and an employee with an assigned manager.
4. As the employee, submit future leave and show the pending balance reservation.
5. As the manager, show the approval request and approve or reject it.
6. Return to the employee to show the resulting status, balance, and notification.
7. Show manager and employee inboxes if Brevo is configured and live delivery has been verified; otherwise show the configuration and explain that transport tests are mocked.
8. Demonstrate attendance, a shift, or the monthly report and CSV export.
9. Explain security, tests, backups, and operational limitations.

Use a separate demo database and test accounts. Use actual demo dates that match a working day in the configured policy; the server rejects requests starting in the past. Do not display the `.env` file or API key during screen sharing.

## Source references for technical follow-up

| Topic | Repository reference |
|---|---|
| Dependencies and commands | [package.json](../package.json) |
| Interface | [src/main.tsx](../src/main.tsx) |
| Login, sessions, and permissions | [server/app.ts](../server/app.ts), [server/security.ts](../server/security.ts) |
| Schema and migrations | [server/database.ts](../server/database.ts), [server/migrations.ts](../server/migrations.ts) |
| Leave rules | [server/leave.ts](../server/leave.ts) |
| Attendance and shifts | [server/attendance.ts](../server/attendance.ts), [server/shifts.ts](../server/shifts.ts) |
| Reports | [server/reports.ts](../server/reports.ts) |
| Email queue and setup | [server/email.ts](../server/email.ts), [EMAIL-SETUP.md](EMAIL-SETUP.md) |
| Background processing | [server/index.ts](../server/index.ts) |
| Deployment and usage | [WINDOWS-SETUP.md](WINDOWS-SETUP.md), [USER-GUIDE.md](USER-GUIDE.md) |
