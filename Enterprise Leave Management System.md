# Simple Leave Management System with No Hosting Subscription

## 1. Goal and cost

Build a practical application with **all the employee, manager, and HR features you listed**, using free software on your existing computer.

Based on your choices:

- Access the app on that computer or other devices on the same Wi-Fi.
- Use built-in email/password login.
- Keep notifications inside the application.
- Use one application server and one local database.
- Target a small organization or project demonstration.

**Software and hosting subscription cost: ₹0**, using existing hardware. Electricity, hardware, and development effort remain your own costs.

The computer must stay on for other users to access the app. Automatic approvals run while the application is running; overdue requests are processed when it restarts.

## 2. Simple architecture and technology

```text
Browser
   ↓
React interface
   ↓
Express backend
   ↓
SQLite database on the host computer
```

The backend serves the built frontend, handles all business operations, and runs scheduled checks. Everything stays in one repository.

| Component | Choice |
|---|---|
| Interface | React, Vite, TypeScript, simple responsive CSS |
| Backend | Node.js, Express, TypeScript |
| Database | SQLite using better-sqlite3 |
| Login | Password hashes and database-backed sessions |
| Background checks | Scheduled task inside the backend |
| Notifications | Database records displayed in the app |
| Reports | Screen tables and CSV downloads |
| Deployment | Build and run on your existing computer |
| Backups | SQLite backup operation to an existing backup location |

SQLite suits this single-server approach. Keep the database on the host computer; users access it through the application rather than opening a shared database file. [SQLite deployment guidance](https://www.sqlite.org/whentouse.html)

Replace the earlier AWS infrastructure, separate worker services, message queues, Microsoft login, and paid messaging integrations with this setup.

## 3. Features and business rules

### Employee dashboard

- Clock in/out and view daily, weekly, and monthly timesheets.
- Mark Office or request Home; show Home as pending until approved.
- Apply for Annual, Sick, and Casual Leave.
- Cancel leave and view balances and request history.
- View assigned shifts, weekly schedules, and shift history.
- Receive notifications for leave submission, approval, rejection, shift assignment/modification, and missing attendance.

### Manager dashboard

- View direct team members and their basic employee details.
- View pending leave requests.
- Approve leave or reject it with mandatory comments.
- Approve or reject WFH requests.
- Assign and modify shifts.
- View team schedules and employee shift history.
- View team attendance, missing attendance, and monthly reports.
- Receive pending leave, attendance exception, and shift conflict alerts.

Managers also retain employee self-service access.

### HR dashboard

- Add employees and create their login accounts.
- Assign departments and reporting managers.
- Deactivate employees while preserving their history.
- Configure Annual, Sick, Casual, and WFH allowances.
- Configure company defaults and department-specific policies.
- Maintain holiday calendars and working weekdays.
- View organization-wide reports and make balance adjustments with recorded reasons.

HR staff retain employee self-service access.

### Leave and approval rules

- Use **one manager approval step**. Requests without an eligible manager go to an HR queue.
- Prevent self-approval. Another HR user handles an HR employee’s request when needed.
- Automatically approve valid leave requests pending for **more than 168 hours**, checking every minute and at application startup.
- WFH requires manual approval and uses its own quota. Approved WFH counts as working time.
- Support full-day and half-day requests.
- Exclude nonworking days and holidays from leave charges.
- Prevent overlapping requests and insufficient available balances.
- Freeze calculated request days and charges on submission so later policy changes do not silently alter them.

Calculate:

**Available balance = allocation + adjustments − approved requests − pending reservations**

Process submissions, decisions, cancellations, and notifications in database transactions so repeated clicks or competing decisions cannot change balances twice.

**Cancellation behavior**

- Pending request: employee cancels immediately.
- Approved future leave: manager approves the cancellation; balance returns after approval.
- Started or completed leave: HR corrects it with an audit entry.
- Initially support whole-request cancellation.

### Keep configuration manageable

Start with annual allowances, full/half-day leave, working weekdays, holiday calendars, and department overrides. HR enters the allowance values before employees submit requests.

Monthly accrual engines, complex approval chains, payroll integration, biometrics, native mobile apps, and AI analytics are later enhancements.

## 4. Database, interfaces, and basic security

### Database design

| Tables | Purpose |
|---|---|
| `employees`, `departments` | Accounts, roles, active status, and manager hierarchy |
| `sessions` | Login sessions |
| `leave_types`, `policies`, `policy_allowances` | Leave/WFH categories and configurable allowances |
| `leave_accounts`, `balance_adjustments` | Employee allocations by year and recorded adjustments |
| `requests`, `request_days` | Leave/WFH dates, charges, status, comments, and approval deadlines |
| `holiday_calendars`, `holidays` | Working calendars and holiday dates |
| `attendance`, `clock_events` | Daily attendance, work sessions, and location |
| `shift_templates`, `shift_assignments` | Shift definitions and dated assignments |
| `notifications`, `audit_logs` | Alerts and important change history |

Use foreign keys, unique employee codes/emails, indexed dates/statuses, and database transactions. Store shift changes as history rather than overwriting the only record.

Use one configurable application timezone, initially **Asia/Kolkata**, with timestamps stored in UTC. Associate overnight shifts with their starting date.

### Application interfaces

Keep a small REST API under `/api` for:

- Login, logout, and current user.
- Employees and departments.
- Leave/WFH requests, balances, approvals, and cancellations.
- Clock-in/out and attendance.
- Shift assignments and schedules.
- Policies, holidays, notifications, and reports.

The server determines permissions from the logged-in account:

- Employee: own records.
- Manager: own records and assigned team.
- HR: organization administration and reporting.

### Security and operation

- Hash passwords using a maintained Argon2 implementation.
- Disable public registration; HR creates accounts.
- Require password changes after temporary-password issuance.
- Use HTTP-only session cookies, CSRF protection, input validation, parameterized SQL, and login rate limits.
- Apply authorization on the server, including report downloads.
- Use HTTPS for Wi-Fi access, with locally trusted certificates.
- Keep the database outside publicly served folders.
- Record approvals, rejections, policy edits, employee deactivation, and balance adjustments.
- Create daily backups while running and document how to restore them.

These controls follow Express’s guidance on transport security, input handling, and secure sessions. [Express security guidance](https://expressjs.com/en/advanced/best-practice-security/)

## 5. Development phases and acceptance

**Estimated effort: 6–8 weeks for one developer**, depending on experience and availability.

| Phase | Timing | Deliverable |
|---|---|---|
| Requirements and screen design | Week 1 | Final feature checklist, simple wireframes, policy examples, and database design |
| Foundation | Week 2 | Login, permissions, employee/department administration, sample accounts |
| Leave and WFH | Weeks 3–4 | Applications, balances, decisions, cancellations, seven-day auto-approval, notifications |
| Attendance and shifts | Weeks 5–6 | Clocking, timesheets, location approval, scheduling, histories, exception alerts |
| Reporting and testing | Week 7 | Monthly reports, CSV exports, permission checks, workflow tests |
| Local deployment and handover | Week 8 | Local/Wi-Fi access, backup/restore procedure, setup guide, and demonstration walkthrough |

**Acceptance checks**

- Each item in your original feature list has a working screen or workflow.
- Employees cannot access another employee’s private records.
- Managers can access only their assigned team.
- Pending requests reserve balance; rejection and cancellation release it correctly.
- Manual and automatic approval cannot process the same request twice.
- Automatic approval handles the exact seven-day boundary and catches up after restart.
- Attendance alerts exclude holidays and approved leave; approved WFH still requires attendance.
- Conflicting shift assignments are blocked and modifications remain visible in history.
- Monthly reports match the underlying attendance and request records.
- Data survives application restarts, and a backup restores successfully.

Deliver the source code, sample data, startup instructions, feature checklist, and short user guide. Maintain it through periodic dependency updates, backup checks, and fixes discovered during use.
