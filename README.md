# Siyawat Consultancy website and workflows

A static site (Python generator) plus a zero-dependency Node 22 server for the APIs and automation. Not live anywhere yet. To go live, follow DEPLOY.md.

## Run
```
python3 src/build.py --out dist      # build the site (fails on dashes, banned words, template markers)
node server/server.mjs               # serve dist and run the APIs on :3000 (see .env.example)
python3 tools/images.py "<Creatives folder>"   # rebuild web images from the Banner N.png files
```
Build flags: `--static` (links end in index.html), `--no-backend` (forms say nothing is sent), `--base-url`, `--index` (allow indexing; default is noindex and `Disallow: /`).

## Workflows (see WORKFLOWS.md for the full design)
- **Lead generation:** form to `/api/lead`, scored and stored, owner emailed, visitor acknowledged. 24 hour reply SLA: warning at 19.2 hours, OVERDUE alert at 24 hours, stops once the lead is marked contacted. Daily digest at 08:00 Dubai.
- **Booking:** `/book/` shows live slots (Mon to Fri, 10:00 to 17:30 Dubai, 30 minutes, 12 hours notice, 21 days ahead, 6 per day). Confirmation and owner email with calendar file, reminders at 24 hours and 1 hour, change or cancel by signed link, double booking blocked by the database.
- **Newsletter:** double opt-in, separate marketing consent, welcome email always, later sequences only when `SEQUENCES_APPROVED=1`, broadcast is a dry run unless `BROADCAST_APPROVED=1` and `confirm: "SEND"`. Unconfirmed sign-ups are purged after 7 days.
- All email goes through one outbox with retries, backoff and de-duplication. Times are stored in UTC and shown in Dubai time (and the visitor's zone on the booking page).

## Tests
```
npm test                                                                  # 42 server tests across 5 files (API, workflows, audit, workspaces, production)
python3 tests/e2e.py                                                     # site-wide browser checks
python3 tests/book_e2e.py                                                # booking flow in a real browser
```

## Also in this repo
- `WORKSPACES.md`: the owner panel at `/admin/` for running several clients, each in its own database file.
- `DEPLOY.md`: VPS setup, backups, restore, updates. `deploy/` holds the systemd and Caddy files. `tools/check-env.mjs` checks settings before launch.
- `.github/workflows/ci.yml` builds the site and runs the tests on every push. Private project, no licence granted.

## Needs the owner
Real email (a Gmail app password or a sender on your own domain), video meeting link, WhatsApp number, trade licence number, legal review of the legal pages, approval for sequences and broadcast, retention periods, hosting. Prices stay indicative until approved.
