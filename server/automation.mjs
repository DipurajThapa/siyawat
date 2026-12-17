// Clock-driven automation: service-level alerts, daily digest, newsletter sequences, broadcast, housekeeping.
import { db, env, BIZ, OWNER_TO, CONFIG, rid, now, queue, kvGet, kvSet, footerFor, sha } from './core.mjs';
import { completeFinished, dubaiParts, fmt, CHANNELS } from './booking.mjs';
import { svcName } from './leads.mjs';
import { runWorker } from './mail.mjs';

const HOUR = 3600000, DAY = 86400000;

// ----- newsletter sequences. Only the welcome email is sent without approval. -----
const ARTICLES = [['website-checklist', 'A website checklist that finds where enquiries are lost'], ['lead-quality', 'How to tell a good lead from a busy one'], ['automation-readiness', 'Is your process ready for automation?']];
export const SEQUENCE = [
  { key: 'welcome', day: 0, scope: 'newsletter', gated: false, subject: 'Your enquiry flow checklist',
    body: s => `Thank you for confirming. Here is the checklist:\n${CONFIG.baseUrl}/guide/enquiry-checklist/\n\nWe will email you when a new insight is ready. You can stop at any time.` },
  { key: 'insights', day: 4, scope: 'newsletter', gated: true, subject: 'Three short reads on turning visitors into enquiries',
    body: () => `Three guides our readers use most:\n\n${ARTICLES.map(([slug, t]) => `${t}\n${CONFIG.baseUrl}/insights/${slug}/`).join('\n\n')}` },
  { key: 'scope', day: 3, scope: 'marketing', gated: true, subject: 'Choosing a scope that fits',
    body: () => `Every service has Basic, Standard and Advanced scopes with exclusions listed. Compare them here:\n${CONFIG.baseUrl}/pricing/\n\nPrices are indicative and confirmed in a written proposal.` },
  { key: 'call', day: 7, scope: 'marketing', gated: true, subject: 'A 30 minute call, when you are ready',
    body: () => `If a conversation would help, pick a time that suits you:\n${CONFIG.baseUrl}/book/\n\nNo pressure. We will tell you honestly if we are not the right fit.` },
];
/** Queue the sequence for a freshly confirmed subscriber. Idempotent per subscriber and step. */
export function queueSequence(sub, at = now()) {
  for (const st of SEQUENCE) {
    if (st.gated && !CONFIG.sequencesApproved) continue;
    if (st.scope === 'marketing' && !sub.marketing_requested) continue;
    queue(sub.id, sub.email, st.scope, st.subject, st.body(sub) + footerFor(sub, st.scope), 0, { sendAt: at + st.day * DAY, refId: sub.id, dedupe: `seq:${sub.id}:${st.key}` });
  }
}

// ----- broadcast (manual, owner approved) -----
export function broadcast({ subject, body, dryRun = true, confirm = '' }) {
  const subs = db.prepare("SELECT * FROM subscribers WHERE newsletter_active=1").all()
    .filter(s => !db.prepare('SELECT 1 FROM suppression WHERE email_hash=?').get(sha(s.email)));
  if (!subject || subject.length < 3 || !body || body.length < 10) { const e = new Error('Subject and body are required.'); e.status = 400; throw e; }
  if (dryRun) return { dryRun: true, recipients: subs.length, sample: subs.slice(0, 3).map(s => s.email.replace(/^(.).*(@.*)$/, '$1***$2')), note: 'Nothing sent.' };
  if (!CONFIG.broadcastApproved) { const e = new Error('Broadcast is not approved on this server (BROADCAST_APPROVED=1 is not set).'); e.status = 403; throw e; }
  if (confirm !== 'SEND') { const e = new Error('Send confirm: "SEND" to proceed.'); e.status = 400; throw e; }
  const id = rid(), t = now();
  db.prepare('INSERT INTO broadcasts(id,subject,scope,recipients,created_at) VALUES(?,?,?,?,?)').run(id, subject, 'newsletter', subs.length, t);
  for (const s of subs) queue(s.id, s.email, 'newsletter', subject, body + footerFor(s, 'newsletter'), 0, { refId: id, dedupe: `bc:${id}:${s.id}` });
  return { dryRun: false, broadcastId: id, recipients: subs.length };
}

// ----- daily digest -----
export function digestText(at = now()) {
  const since = at - DAY, today = dubaiParts(at).date;
  const leads = db.prepare('SELECT name,priority,service,source,created_at FROM leads WHERE created_at>? ORDER BY created_at DESC').all(since);
  const overdue = db.prepare("SELECT name,email,created_at FROM leads WHERE status='new' AND source!='booking' AND created_at<=? ORDER BY created_at").all(at - BIZ.replyHours * HOUR);
  const calls = db.prepare("SELECT name,channel,start_utc,service FROM bookings WHERE status='confirmed' AND start_utc>=? AND start_utc<? ORDER BY start_utc").all(at, at + 2 * DAY);
  const subs = db.prepare('SELECT COUNT(*) n FROM subscribers WHERE confirmed_at>?').get(since).n;
  const L = [`Daily summary for ${today} (Dubai)`, '', `New leads in the last 24 hours: ${leads.length}`, ...leads.map(l => `  - [${l.priority}] ${l.name}, ${svcName(l.service)}, via ${l.source}`),
    '', `Waiting for a reply beyond ${BIZ.replyHours} hours: ${overdue.length}`, ...overdue.map(l => `  - ${l.name} <${l.email}> since ${fmt(l.created_at)}`),
    '', `Calls in the next 48 hours: ${calls.length}`, ...calls.map(c => `  - ${fmt(c.start_utc)}: ${c.name} (${CHANNELS[c.channel]}, ${svcName(c.service)})`), '', `New confirmed subscribers: ${subs}`];
  return { text: L.join('\n'), leads: leads.length, overdue: overdue.length, calls: calls.length, subs };
}

// ----- the tick -----
export async function tick(at = now()) {
  const out = { completed: completeFinished(at), slaWarned: 0, slaBreached: 0, digest: false, purged: 0 };
  // service level: warn at 80 percent of the reply promise, alert when it is passed
  const warnAfter = BIZ.replyHours * HOUR * 0.8, breachAfter = BIZ.replyHours * HOUR;
  for (const l of db.prepare("SELECT * FROM leads WHERE status='new' AND first_contact_at IS NULL AND source!='booking'").all()) {
    const age = at - l.created_at;
    if (age >= breachAfter && !l.sla_breached) {
      queue(null, OWNER_TO, 'lead-sla', `OVERDUE: ${l.name} has waited ${BIZ.replyHours} hours`, `${l.name} <${l.email}> ${l.phone || ''} wrote ${fmt(l.created_at)} about ${svcName(l.service)}.\nThe ${BIZ.replyHours} hour reply promise has passed. Reply now, then mark the lead as contacted.`, 0, { sendAt: at, refId: l.id, dedupe: `sla2:${l.id}` });
      db.prepare('UPDATE leads SET sla_breached=1,sla_warned=1 WHERE id=?').run(l.id); out.slaBreached++;
    } else if (age >= warnAfter && !l.sla_warned && !l.sla_breached) {
      queue(null, OWNER_TO, 'lead-sla', `Due soon: reply to ${l.name} within ${Math.round((breachAfter - age) / HOUR)} hours`, `${l.name} <${l.email}> wrote ${fmt(l.created_at)} about ${svcName(l.service)} (${l.priority}).`, 0, { sendAt: at, refId: l.id, dedupe: `sla1:${l.id}` });
      db.prepare('UPDATE leads SET sla_warned=1 WHERE id=?').run(l.id); out.slaWarned++;
    }
  }
  // daily digest at 08:00 Dubai, once per Dubai date
  const p = dubaiParts(at);
  if (p.min >= 8 * 60 && kvGet('digest:last') !== p.date) {
    const d = digestText(at); kvSet('digest:last', p.date);
    queue(null, OWNER_TO, 'digest', `Siyawat daily summary: ${d.leads} new, ${d.overdue} overdue, ${d.calls} calls`, d.text, 0, { sendAt: at, dedupe: `digest:${p.date}` }); out.digest = true;
  }
  // housekeeping, at most hourly
  if (at - Number(kvGet('purge:last') || 0) > HOUR) {
    kvSet('purge:last', at);
    const stale = "SELECT id FROM subscribers WHERE confirmed_at IS NULL AND created_at<?";
    db.prepare(`DELETE FROM consent_events WHERE subscriber_id IN (${stale})`).run(at - 7 * DAY); db.prepare(`DELETE FROM tokens WHERE subscriber_id IN (${stale})`).run(at - 7 * DAY);
    const r1 = db.prepare('DELETE FROM subscribers WHERE confirmed_at IS NULL AND created_at<?').run(at - 7 * DAY).changes;
    db.prepare('DELETE FROM tokens WHERE expires_at<?').run(at - 7 * DAY);
    db.prepare('DELETE FROM rate_limits WHERE window<?').run(at - DAY);
    db.prepare("DELETE FROM outbox WHERE status IN ('sent','suppressed') AND created_at<?").run(at - 30 * DAY); // delivered copies carry personal details, so they are not kept long
    db.prepare("DELETE FROM outbox WHERE status='failed' AND created_at<?").run(at - 90 * DAY);
    try { db.prepare('DELETE FROM owner_audit WHERE at<?').run(at - 400 * DAY); db.prepare('DELETE FROM owner_sessions WHERE expires_at<?').run(at); } catch {}
    out.purged = Number(r1);
  }
  out.mail = await runWorker(50, at);
  return out;
}
