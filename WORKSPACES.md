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
- **CRM:** contacts, pipeline stages (new, contacted, qualified, proposal, won, lost), notes, tasks with due dates, deal value, source.
- **Blog and CMS:** draft, review, scheduled, published, archived. Markdown subset rendered safely. Scheduled posts go live on their own.
- **Reports:** monthly numbers (new leads, change on last month, deals won and value, sources, pipeline, tasks done, posts published), goal results with target percentages, next steps. Print or save as PDF from the panel.
- **Status:** onboarding, active, paused, offboarded, plus a health flag (on track, watch, needs attention) from overdue tasks, untouched leads and posts waiting for review.

## Connecting a client website
- Read posts: `GET /api/public/<client slug>/posts` and `/api/public/<client slug>/posts/<post slug>` (published only, no login).
- Send leads from the client's server: `POST /api/public/<client slug>/lead` with header `X-Ingest-Key`. Create the key in the client's Settings tab. It is shown once and can be replaced at any time. Never put it in browser code.
- Paused and offboarded clients stop serving both.

## Backups
Use the [encrypted snapshot and restore procedure](deploy/README.md#backup-and-recovery). The main registry and all registered client databases are recovered together into a new directory.
