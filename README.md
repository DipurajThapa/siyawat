# Siyawat Consultancy website and workflows

The Python generator produces HTML and assets. A single Node.js process serves the site and runs the API, SQLite databases, scheduled jobs and owner panel. Use Node 24.12 or newer and Python 3.13. The Node server has no external package dependencies.

## Local development

```sh
python3 -m pip install -r requirements-test.txt
python3 -m playwright install chromium
npm run build
npm test
npm run e2e
npm start
```

The local server listens at http://127.0.0.1:3000. Export the settings in .env.example or run node --env-file=.env server/server.mjs with a private .env file. The browser suites can also use installed Chrome with BROWSER_CHANNEL=chrome. Test output goes to shots/. The default build goes to dist/ and blocks indexing. Use synthetic data in development.

## Public releases

Follow [the production runbook](deploy/README.md). The separate npm run build:production command writes dist-production/ and requires an HTTPS origin and reviewed policies. Production startup checks the build, mail settings, database path, worker and secrets. Private previews must stay behind access controls.

To regenerate images use python3 tools/images.py with the creatives directory. For offline previews use python3 src/build.py --out dist-static --static --no-backend.

## Workflows (see WORKFLOWS.md for the full design)
- **Lead generation:** form to `/api/lead`, scored and stored, owner emailed, visitor acknowledged. 24 hour reply SLA: warning at 19.2 hours, OVERDUE alert at 24 hours, stops once the lead is marked contacted. Daily digest at 08:00 Dubai.
- **Booking:** `/book/` shows live slots (Mon to Fri, 10:00 to 17:30 Dubai, 30 minutes, 12 hours notice, 21 days ahead, 6 per day). Confirmation and owner email with calendar file, reminders at 24 hours and 1 hour, change or cancel by signed link, double booking blocked by the database.
- **Newsletter:** double opt-in, separate marketing consent, welcome email always, later sequences only when `SEQUENCES_APPROVED=1`, broadcast is a dry run unless `BROADCAST_APPROVED=1` and `confirm: "SEND"`. Unconfirmed sign-ups are purged after 7 days.
- All email goes through one outbox with retries, backoff and de-duplication. Times are stored in UTC and shown in Dubai time (and the visitor's zone on the booking page).
