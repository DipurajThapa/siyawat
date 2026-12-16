# Workflows: design

Company: Siyawat Consultancy FZ-LLC. Owner contact: dipuraj.thapa@gmail.com, +971 56 356 5659, Dubai, UAE. Reply promise: 24 hours.
One owner, one calendar, time zone Asia/Dubai (UTC+4, no daylight saving). All times are stored as UTC milliseconds.

## 1. Appointment booking

Visitor picks a slot on `/book/`, leaves minimal details, receives a confirmation with a calendar file, can cancel or reschedule from an emailed link, and is reminded automatically.

State: `confirmed` → `cancelled` | `completed` | `no_show`. A reschedule edits the slot of a confirmed booking and keeps its id.

Rules (defaults in `server/booking.mjs`, overridable with `BOOKING_CONFIG` JSON):
- Monday to Friday, 10:00 to 17:30 Dubai, 30 minute slots on the half hour, 12 hours minimum notice, 21 day horizon, max 6 per day.
- A database unique index on the start time of confirmed bookings makes double booking impossible, even for simultaneous requests.
- Owner blackout dates through the admin API.
- Channel: phone call (we call the visitor, phone required), video call (link from `MEETING_URL`, else sent in the confirmation), WhatsApp call (needs `CONTACT.whatsapp`, hidden until set).

Automation on booking: lead row created or linked (`source=booking`), confirmation email with `.ics` to the visitor, notification with `.ics` to the owner, reminders to the visitor at 24 h and 1 h before and to the owner at 1 h before. Reminders are suppressed automatically if the booking is cancelled or moved. After the end time the booking becomes `completed` unless the owner marks `no_show`.

Manage link is an HMAC of the booking id (no account). Tokens are scope specific.

## 2. Newsletter

`subscribe` → pending → email link → confirm page → `active`. Optional second consent (service updates) is stored and confirmed separately. Every email has a per-scope unsubscribe link and one-click `List-Unsubscribe`.

Automation:
- Confirmation reminder once after 24 h if still unconfirmed. Unconfirmed records are deleted after 7 days.
- Welcome email with the checklist on confirmation.
- Follow-up sequence (newsletter insights on day 4, marketing notes on day 3 and day 7) is written in code but only queued when `SEQUENCES_APPROVED=1`. Default off.
- Broadcast to active subscribers: dry run by default, real send needs `BROADCAST_APPROVED=1` and `confirm: "SEND"`.
- Unsubscribe and suppression always win. Erase removes data and keeps only a hash in suppression.

## 3. Lead generation

Sources: enquiry form (`/contact/`), booking, newsletter (not a lead until they enquire). Every lead is scored hot, warm or cold and stored with its source and UTM values.

Automation:
- Acknowledgement to the lead promising a reply within 24 hours, with a link to book a time.
- Owner notification with priority in the subject. Optional outbound webhook (`LEAD_WEBHOOK_URL`) with retries.
- Service level: owner warning at 20 hours and overdue alert at 24 hours while status is `new`. Hot leads alert immediately.
- Daily digest to the owner at 08:00 Dubai: new leads, today's and tomorrow's calls, overdue leads, new subscribers.
- Lead timeline (`lead_events`) records every automated and manual step.
- Admin API and a small CLI (`tools/admin.mjs`) list leads, bookings and stats, and change status.

## Reliability

Everything asynchronous goes through one `outbox` table with retries, backoff, idempotency keys and crash recovery. A single `tick()` function runs the clock-driven automation every 30 seconds and accepts a time argument, so tests can move time forward. Providers: SMTP (works with a Gmail app password), Resend, console (development).

## Test plan

- API tests with fake clock: slots, rules, double booking race, cancel, reschedule, reminders, completion, SLA alerts, digest, sequences, confirmation reminder, purge, broadcast, webhook retry.
- Mail tests against a fake SMTP server and a fake Resend endpoint: MIME, `.ics` attachment, headers.
- Browser tests: book, cancel, reschedule, conflict, mobile, finder to booking, newsletter, enquiry.

## Audit round additions (2026-12-12)
- Environment: `TRUSTED_HOPS` (default 1, proxies whose X-Forwarded-For entry is trusted, read from the right), `LEAD_GLOBAL_MAX` (80 per 10 min), `SUB_GLOBAL_MAX` (150 per 10 min), `BOOK_GLOBAL_MAX` (30 per hour). These stop floods from many addresses.
- SLA alert timing is 19.2 hours (80 percent of the 24 hour reply promise).
- Calendar files carry an increasing SEQUENCE per booking, so changes and cancellations always replace the earlier invitation.
- Cancelling is a two step action (link, then a confirm button). Calls that have started cannot be changed online.
- Fixed UAE holidays (1 Jan, 2 and 3 Dec) are never offered. Moving Islamic holidays go into the `blackouts` table.
- Production refuses to start with `TEST_MODE=1` or `EMAIL_MODE=console`.
- Open product decision: bookings confirm instantly without email verification. A 30 per hour global cap limits abuse. Email-confirmed holds plus a CAPTCHA is the proper fix.
