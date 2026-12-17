# Client workspaces, CRM, blog and reports

Run many clients from one owner panel at `/admin/`. Each client is a separate workspace with its own database file, so data cannot mix.

## How isolation works
- One SQLite file per client in `server/data/clients/<client id>.sqlite`. There is no shared client table, so no query can return another client's rows.
- A client database is only opened through one function that checks the id format, the registry entry and the id stored inside the file.
- The client list screen shows counts only. Row ids are random 32 character values and only resolve inside their own client.
- Deleting a client deletes its file. Export gives the full contents as one JSON file.
- Tests in `tests/workspace.test.mjs` prove this: another client's contact, task and post ids return 404, path tricks fail, files contain no foreign data, public feeds and lead keys stay inside their client.

## Owner login
- Password is `ADMIN_SECRET`. Use a long random value in production.
- Sessions last 12 hours, use an HttpOnly SameSite=Strict cookie, and are throttled (6 attempts per 10 minutes per address).
- Changes made from the panel need a same-origin request plus a custom header. Scripts can use `Authorization: Bearer <ADMIN_SECRET>`.
- Every sign-in, client change, key change, export and deletion is written to the activity log.

## What each client has
- **CRM:** leads (new, contacted, nurture, qualified, unqualified, converted), deals (qualification, meeting, proposal, negotiation, won, lost), organizations, timeline of notes, calls, emails, WhatsApp and meetings, tasks, saved views, templates, CSV import and export. See CRM-CMS-OPERATIONS.md.
- **Home workspace:** Siyawat's own site is workspace #1 and shares its data with the website forms.
- **CMS:** articles and pages with draft, review, scheduled, published, archived, revisions, SEO fields, redirects, media and a link check. Scheduled items go live on their own.
- **Reports:** monthly numbers (new leads, change on last month, deals won and value, sources, pipeline, tasks done, posts published), goal results with target percentages, next steps. Print or save as PDF from the panel.
- **Status:** onboarding, active, paused, offboarded, plus a health flag (on track, watch, needs attention) from overdue tasks, untouched leads and posts waiting for review.

## Connecting a client website
- Read posts: `GET /api/public/<client slug>/posts` and `/api/public/<client slug>/posts/<post slug>` (published only, no login).
- Send leads from the client's server: `POST /api/public/<client slug>/lead` with header `X-Ingest-Key`. Create the key in the client's Settings tab. It is shown once and can be replaced at any time. Never put it in browser code.
- Paused and offboarded clients stop serving both.

## Backups
Backups: `tools/backup.mjs` makes an encrypted, checked copy of the main database and every client database (see DEPLOY.md, steps 7 to 9). Do not copy live database files by hand.

## Follow-up tasks and list navigation

Task completion can be reversed in Tasks or in the linked lead or deal. Saving a timeline entry or adding a task leaves other editor fields in place. Owner deletion of a lead removes its timeline and deals and keeps tasks with the deleted links cleared. The privacy erasure workflow continues to delete the linked records.

Leads, deals, tasks and content show up to 50 items per page in the panel. The API accepts `limit` and `offset` on these lists and returns the matching `total`. Dashboard previews show up to 20 items per queue and the totals cover all matching records.
