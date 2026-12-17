# CRM workflow audit

17 December 2026 · All five findings fixed and verified locally

| Finding | Resolution | Verification |
| --- | --- | --- |
| CRM-01 | Checkbox events reach the update handler. Failed requests restore the prior checkbox state. Retries preserve completion time. | Completed, reopened and completed again across reloads. Checked contact history, activity, summary and report state. |
| CRM-02 | Contact deletion detaches tasks and deletes notes in one transaction. The prompt explains what stays. | Both open and completed tasks survived in the workspace, export and reports. |
| CRM-03 | Notes and tasks update in place. Saving a deal keeps unfinished note and task drafts. Closing warns about pending edits. | Added a note, added a task, saved a deal and submitted another pending note. The report showed AED 5,000 won. |
| CRM-04 | Full counts drive summaries and health. The 20-item previews identify omitted work. | 501 overdue tasks, stale leads and posts in review per category returned accurate totals. Browser checked labels with 50 per category. |
| CRM-05 | Contacts, tasks and posts support ordered pages. Contact stage counts include every matching page. | 501 unique IDs per list across two API pages, filtered counts, tied dates, browser navigation and refresh. |

The updated suites passed 40 Node tests, 28 admin checks, 447 public-site checks and 22 booking checks. All tests used isolated data. No production rollout or historical recovery was performed. See [workspace behavior](WORKSPACES.md) for the retention and pagination rules.

## Integration with current main

The newer workspace uses leads, deals and timeline entries. The fixes apply to the Tasks tab and linked tasks on lead and deal screens. The owner lead deletion keeps linked tasks, while the privacy erasure workflow retains its cascade. Lists support paging for leads, deals, tasks and content. The verification totals above describe the original branch.

## Original findings at revision `7105b67`

The following reproduction steps and line numbers describe the original version.

### CRM-01 · High · Checking Done does not complete a task

Create a contact, add a follow-up task, open Tasks, check Done and reload. Chromium shows `Cannot read properties of undefined (reading 'target')`. The checkbox briefly looks checked, then the task is open after reload.

In `server/admin/admin.js` lines 26 and 142, the action wrapper calls the handler without the change event. Reading `ev.target.checked` fails before the update request. The initial patch was verified in a disposable copy and has since been incorporated into the application.

### CRM-02 · High · Contact deletion silently removes linked tasks

Create a contact and a linked task. Confirm Delete contact. The prompt asks “Delete this contact and its notes?” but the task disappears from Tasks as well. The server deletes all linked tasks, including completed work. See `server/admin/admin.js` line 129 and `server/workspace.mjs` line 236.

Show how many tasks will be removed before confirming. If follow-ups should survive deletion, detach them. Until then, record outstanding work separately before deleting a contact.

### CRM-03 · Medium · Adding a note discards pending deal edits

Open a new contact, select Qualified, enter AED 5,000 and click Add note with a note entered before clicking Save. The note persists, but the dialog reopens at New and AED 0 without warning. The dialog is rebuilt from saved data in `server/admin/admin.js` lines 120–128. Add task uses the same refresh pattern.

Preserve edits or warn before discarding them. For now, save the stage and amount first, then reopen the contact to add notes.

### CRM-04 · Medium · Dashboard understates overdue work

Create 501 open tasks with past due dates for one client. The client summary returns 501 open and only 20 overdue. Reports correctly returns 501 overdue. The summary counts a preview limited to 20 rows in `server/workspace.mjs` lines 129–144. Stale lead and review counts use the same pattern.

Use full counts for totals and retain the limit only on previews. Verify the dashboard against Reports at 20 and 21 overdue tasks.

### CRM-05 · Medium · Records beyond 500 are absent from the board and task list

Create 501 contacts and 501 tasks in one workspace. The summary counts 501 of each, but each list endpoint returns only 500. The panel has no next page. Records remain stored. See `server/workspace.mjs` lines 218 and 242 and `server/admin/admin.js` lines 104–115 and 135–144.

Add pagination with a stable sort and visible totals. Verify that each of the 501 records is reachable exactly once.

### Original verification scope

The unmodified local copy passed 38 Node tests and all existing Chromium checks across the public site (447), booking (22) and admin panel (10). These covered enquiry capture, booking and linked leads, client-specific intake, owner login, isolation, stage changes, notes, reporting and export. Additional browser and API probes exposed the five findings above. Only the focused browser probe was repeated with the proposed fix.

Tests used temporary SQLite databases and synthetic records. No production access, live outbound delivery or external webhook delivery was tested.
