# User guide

## First HR setup and accounts

1. Run the Windows setup script. Create the first HR account with an email and a password of at least 12 characters. Password input is hidden; no preset password is provided.
2. Start the application and sign in at the configured address, normally `http://localhost:3000`.
3. Open **Departments** to create departments.
4. Open **People → Add employee**. Enter a unique code/email, name, role, department, reporting manager, and temporary password. Create managers before assigning their employees.
5. Share credentials privately. New accounts must change their temporary password before accessing business records.
6. Use **Edit** to update account details, departments, roles, and reporting managers. Cycles and self-reporting are blocked.
7. **Deactivate** revokes access and preserves history. Reassign active direct reports before deactivating a manager. **Reactivate** restores access; inactive periods are excluded from missing-attendance checks using the recorded status history.
8. **Reset password** issues a new temporary password and revokes sessions. Existing passwords cannot be displayed. Keep a second active HR account for recovery; the last active HR account cannot be deactivated or demoted.

## Policies and allowances — configure before requests

In **Policies**, choose **Company default**, select a holiday calendar and working weekdays, enter the Annual/Sick/Casual/WFH yearly allowances, and save. Values are organization choices; the application does not assume entitlement amounts.

Create calendars and holidays on the same screen. To apply a department override, choose the department and save its calendar, weekdays, and four allowances. Removing the override restores inheritance from the company policy.

An employee/type/year account takes its initial allocation from the effective policy when first used by a request or adjustment. Existing annual allocations stay fixed when a policy changes. Use **Adjust an employee’s balance** for an existing account: choose the employee, year and type, enter positive/negative days in increments of 0.5, and record the reason. Adjustments cannot make available balance negative. Employees receive a notification; history appears under **Leave & WFH** or the manager/HR balance viewer under **Approvals**.

**Available = allocation + adjustments − approved charges − pending reservations.** Holiday/weekday edits affect new request calculations; the charged dates and units on submitted requests remain frozen.

## Apply for leave or Home/WFH

All roles have employee self-service access.

1. Open **Leave & WFH** and review the relevant year's balances.
2. Choose Annual, Sick, Casual, or Work from home; enter start/end dates, full day(s) or a morning/afternoon half day, and the reason.
3. Submit. Half days cover one date; nonworking weekdays and holidays are excluded. Requests with no chargeable dates, overlaps, or insufficient yearly balances are rejected. Cross-year requests use separate year accounts.
4. Pending requests reserve balance immediately. Expand **Charged dates** in history to see the frozen units.
5. Watch **Notifications** or refresh history for decisions.

The active reporting Manager/HR makes one decision. If no eligible manager exists, another HR user handles the fallback queue. Nobody can approve their own request. Valid non-WFH leave pending for **more than 168 hours** is approved automatically; checks run at startup and every minute, including restart catch-up. WFH always requires a manual decision.

## Manager and HR decisions

Open **Approvals**. The initial list contains requests you may decide, including cancellation requests. Select **Show all permitted history** to inspect your team/organization history. Managers see only themselves/direct reports; HR sees the organization. HR may see a request without being its assigned approver.

Choose **Approve** or **Reject**, enter a comment, and confirm. Rejection requires a comment. For a cancellation request, **Approve cancellation** returns its charge; **Keep leave** rejects the cancellation and needs a reason. Competing decisions cannot apply twice.

The balance viewer lets managers/HR choose an employee and year, with allocation, adjustments, approved charges, and pending reservations displayed separately.

## Cancellations and corrections

- **Pending:** use **Cancel request** with a reason; its reservation is released immediately.
- **Approved, future start:** request cancellation. The charge stays until the assigned approver approves the cancellation.
- **Started/completed, or cancellation pending when leave starts:** another HR user records an **HR correction** with a reason. This cancels the whole request, restores the charge, and records the correction in the audit log.

Whole-request cancellation is supported. For a partial change, cancel/correct the original and submit a replacement for the required dates. A future approved WFH request follows the same cancellation flow.

## Attendance and timesheets

In **Attendance**, choose **Office** and **Clock in**, then **Clock out** when finished. You may record multiple sessions. Clock out before changing Office/Home; session locations are preserved.

For **Home**, submit a WFH request for the work date first. Clocking is allowed when it is pending or approved. The timesheet shows Home as **PENDING** until approval and shows rejected/cancelled status if the request is declined or corrected. A Home clock event does not itself approve WFH or spend a second quota charge. Approved WFH is a working-day category but still needs attendance.

Use the daily, seven-day, or monthly selector to view sessions and worked time. Managers/HR can select permitted employees. An open session is displayed even if its work date lies outside the selected period. Running-session totals are calculated as of refresh.

Clock-in during an assigned overnight shift uses that shift's starting date; clock-out remains attached to the same attendance record. All displayed times use the application timezone, initially Asia/Kolkata, and clock timestamps use the server's time.

Missing attendance excludes holidays, nonworking weekdays, inactive employment periods, and approved full-day non-WFH leave. Half-day leave and approved WFH still require attendance. Unassigned workdays are checked after the day ends; assigned shifts after their ending time plus one hour. Automated checks run at startup and every minute. They save progress per employee, backfill from account creation on the first run, and catch up all unchecked dates after an outage, including outages longer than 31 days. Recent dates (the last 31 days and today) are rechecked for overnight grace periods and leave/calendar corrections. Alerts are deduplicated, and sessions open for more than 18 hours also generate a warning. Historical reports can inspect older months.

After upgrading an existing database, the first check may generate notifications for older missing workdays. Existing alerts are preserved and are not sent again. Historical checks use the employee's effective policy and recorded account activation history, as timesheets do.

## Shifts and weekly schedules

**Schedule** shows one week of your permitted employees' assignments. Choose another starting date to browse other weeks; **Include modification history** also shows superseded versions.

Managers/HR can create named shift templates with start/end times. An end time earlier than the start means the next day; equal start/end times are rejected. Managers assign their direct reports; HR can assign any active employee.

Choose employee, template, starting date and reason, then **Assign shift**. Overlapping assignments and approved-leave conflicts are blocked with an in-app conflict notification. If leave is approved after a shift already exists, the approver receives a conflict alert to review the schedule.

Use **Modify** on an unstarted assignment to save a new version. The old version remains in history and the employee receives a notification. Started shifts cannot be rewritten. Existing assignment names/times are snapshots; create another template for a new shift pattern.

## Monthly reports and CSV

In **Reports**, choose the month and, for managers/HR, a permitted employee or all permitted employees. Reports show scheduled working days under the current calendar, days with clock sessions, actual clock minutes, approved non-WFH leave units, approved WFH units, missing days, and open sessions. Approved WFH is displayed separately from actual clocked time, so a missing clock is visible.

Choose an employee name for daily records and **Download CSV** for the summary. CSV and JSON use the same report calculation and the same server-side permissions. Historical leave units come from frozen request days; expected weekdays/holidays use the current configured calendar. Open sessions include elapsed time through refresh, so close sessions before finalizing a monthly report.

## Notifications, audit, and security

**Notifications** displays your latest 100 messages, including request submission/decisions, cancellations, adjustments, shifts, missing attendance, and clock exceptions. Use **Mark read** to acknowledge them; older records remain in the database.

If the administrator enables [email notifications](EMAIL-SETUP.md), leave/WFH submissions email the assigned manager (or eligible HR fallback), and employees receive confirmations, decisions, and cancellation updates. Employees also receive shift assignments/modifications, account and password updates, balance adjustments, and applicable policy/holiday announcements. Recent missing-attendance and long-open-clock alerts email the employee and eligible approvers. Older attendance catch-up records stay in-app. Policy and holiday announcements exclude the editing HR user and inactive users; employees with department overrides do not receive unrelated company-policy changes. Passwords are provided separately by HR. Email may be delayed while the host or internet connection is unavailable. In-app notifications remain available independently.

HR's **Audit log** shows the latest 200 recorded actions. The database retains the full audit history for account edits, policy/calendar edits, balance changes, leave decisions/corrections, shifts, clock events, and restores.

**Security** changes your password and signs out other sessions. Use **Sign out** on shared computers. Sessions expire after eight hours by default. The host must remain running and awake for access and background checks.

## Short demonstration walkthrough

1. As HR, configure the company policy, create a department, and create a Manager and Employee reporting to that manager.
2. As the Employee, change the temporary password and submit future Annual leave. Observe the pending reservation.
3. As the Manager, approve it. As the Employee, request cancellation; as the Manager, approve cancellation and check the returned balance.
4. As the Employee, submit today's WFH request on a working date, then clock in from Home. Observe pending Home status. As the Manager, approve WFH; refresh the timesheet and clock out.
5. As the Manager, create a shift template and assign a future shift. Modify it and turn on history to see both versions. As the Employee, verify the schedule and notification.
6. As the Manager/HR, inspect monthly and daily reports and download CSV. Confirm another team's records are excluded for the Manager.
7. As HR, add a reasoned balance adjustment and inspect the employee's history and audit log.
8. Follow the Windows guide to create and restore a backup while the app is stopped. Sign in again and verify the records.
