# CRM, CMS and automation: operations guide

Siyawat Consultancy runs one system. The public website, the CRM and the owner panel share the same server and the same records. Nothing is typed twice.

## 1. Architecture in one picture

```
Visitor -> website forms (enquiry, booking, newsletter)
              |
              v
   MAIN DATABASE  (intake truth: consent, reply clock, emails, bookings, subscribers)
              |  reconcile job (after each enquiry, after each worker run, every 30 s)
              v
   HOME WORKSPACE "Siyawat Consultancy (own site)"  (workspace #1)
     leads, deals, organizations, interactions, tasks, templates, settings,
     pages and articles, media, redirects, revisions
              |
              +--> /insights/, CMS pages, sitemap, JSON-LD  (served by the same server)
              +--> /admin/  owner panel (one password, audit log)

Client workspaces: one SQLite file each, same CRM and CMS, no newsletter or site-health tabs.
```

## 2. Source of truth

| Data | Owner | Notes |
|---|---|---|
| Enquiry form fields, consent record, 24 hour reply clock, outgoing email queue | Main database | Cannot be edited from the panel |
| Bookings, slots, ICS files | Main database | The CRM shows each booking as a meeting on the timeline plus a "Prepare for the call" task |
| Newsletter subscribers and consent | Main database | Panel shows counts and a download only |
| Lead pipeline status | Home workspace | Status changes flow back to the main database through `setLeadStatus` |
| Deals, organizations, interactions, tasks, notes, templates, settings | Home workspace | Never copied back |
| Pages, articles, media, redirects, revisions | Home workspace | Static pages in the build always win over a CMS address |
| Client data | That client's own file | No query crosses files |

## 3. Workflows

| Workflow | Trigger | Conditions | Actions | Human step | On failure |
|---|---|---|---|---|---|
| Enquiry to lead | Website form or `POST /api/public/<slug>/lead` | Valid fields, consent ticked | Save in main DB, copy to CRM, match on email, create "Reply to" task, assign by rule | You reply | Sync retries every 30 s; Site health shows the backlog |
| Duplicate enquiry | Same email or reference again | Match found | Add a "Repeat enquiry" timeline entry, no new lead | None | n/a |
| Acknowledgement | New enquiry | Email configured | Queue a confirmation email | None | Outbox retries; Site health lists failures |
| Booking | Booking form | Free slot | Confirm, ICS file, reminder emails, CRM meeting plus prep task | You hold the call | Retries, cancellation closes the prep task |
| Reply clock | Time passes | Lead not yet contacted | Mark late after the SLA hours; overview lists it | You reply | Rule runs hourly and on demand |
| Stale lead | Time passes | No contact for the stale period | One follow-up task per week | You follow up | Idempotent by key |
| Pipeline | Stage change | Lost needs a reason | Proposal adds a follow-up task; Won adds the onboarding checklist; reopening closes it | You move deals | Server refuses invalid moves |
| Content | Draft, review, publish, schedule | Blockers must be clear (title, body length, https canonical) | Revision saved, sitemap and page update, slug change adds a 301 | You approve | Publish refused with the reason |
| Scheduled publish | Tick (every 30 s) | Date passed | Publish | None | Retries on next tick |
| Newsletter | You press send | `BROADCAST_APPROVED=1` and typing SEND | Queue to confirmed subscribers with unsubscribe link | You approve | Dry run is always available; real send otherwise returns 403 |
| Escalation | Time passes | Task overdue by 3 days | Raise to high priority | You work it | Idempotent |

Nothing in the rules engine emails a lead on its own. Every message to a lead is sent by you.

## 4. Integration inventory

| Integration | Purpose | Cost | Secret and where it lives |
|---|---|---|---|
| SMTP (your own mailbox) | Acknowledgements, reminders, newsletter | Free with your mail host | `SMTP_*` env vars, server only |
| ICS calendar files | Booking invites | Free | None |
| WhatsApp click-to-chat links | Reply from the lead dialog, logged on the timeline | Free | None (no API) |
| Signed webhook `LEAD_WEBHOOK_URL` | Send each new lead to n8n or similar | Free to emit; n8n is your own choice | `LEAD_WEBHOOK_SECRET` (HMAC signature, retries, duplicate-safe) |
| Per-client ingest key | Client website posts leads | Free | Shown once in the client's Settings |
| Owner bearer API | Scripts and n8n read or write the CRM | Free | `ADMIN_SECRET` |

No paid API is used. Optional email providers (`RESEND_API_KEY`) exist in the code but are not enabled.

## 5. Daily use (no code)

1. Sign in at `/admin/`. Open "Siyawat Consultancy (own site)".
2. Overview lists late replies, today's tasks, stale leads and the weighted pipeline.
3. Leads: search, filter, switch to the board, drag a card or use the Move control, open a lead for the timeline, template reply, WhatsApp and Convert to deal.
4. Deals: move through stages; Lost asks for a reason; Won creates the onboarding checklist.
5. Content: create a draft, write in markdown, check the Checks panel, Publish or Schedule. Renaming a live address adds a redirect.
6. Media: upload an image with alt text. The browser resizes to 1600 px WebP.
7. Automation: change reply hours, team, sources, lost reasons, checklist, custom fields, email templates.
8. Site health: email queue, sync backlog, webhook status. "Run the sync now" forces a copy.

## 6. Maintenance

- Backups: `tools/backup.mjs` (see DEPLOY.md). A migration to a new schema writes `migrations/<id>-before-v2-<time>.sqlite` first.
- Tests: `npm test`, `python3 tests/e2e.py`, `python3 tests/book_e2e.py`, `python3 tests/admin_panel.py`.
- Adding a team member: add the name under Automation. Roles are not built; access is owner only. Sessions and the audit log already carry the actor, so roles can be added later.
- Recurring cost today: a VPS and a domain. SMTP and TLS (Caddy with Let's Encrypt) are free.

## 7. Why Frappe CRM was not installed

Frappe CRM is AGPL-3.0 and needs the Frappe framework, MariaDB and Redis. That would add a second heavy system and a second copy of every lead. The built-in CRM now covers the features you will use: leads and deals with convert, contacts and organizations, timeline of calls, emails, WhatsApp and meetings, tasks, kanban and list views, saved views, email templates, reply-time tracking, assignment rules, custom fields, CSV import and export, and reports. Not built: telephony call recording, per-role permissions, and email sync from a mailbox.
