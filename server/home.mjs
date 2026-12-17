// Workspace #1: the Siyawat site's own leads, calls, content and newsletter, managed in the same panel as clients.
//
// Source of truth (one owner per kind of data, so nothing is entered twice):
//   Main database  -> the enquiry as submitted, consent records, the 24 hour reply clock and emails, bookings and slots, subscribers, the outbox.
//   Home workspace -> the pipeline: lead status, deals, organizations, interactions, tasks, owner notes, and all page/article content.
// A one-way copy (reconcile) brings new leads and bookings into the workspace. Status changes made in the workspace flow back to the
// main database so the reply clock stops and the legacy views stay correct. Both directions are idempotent and safe to repeat.
import { db, now, rid, kvGet, kvSet, sha, norm, validEmail, BIZ, CONFIG, HAS_EMAIL, env, httpErr, json } from './core.mjs';
import { open, homeId, registerRoutes, ownerAudit } from './workspace.mjs';
import { hooks, addLead, updateLead, deleteLead, runRules } from './crm.mjs';
import { publishDue } from './cms.mjs';
import { setLeadStatus } from './leads.mjs';
import { broadcast } from './automation.mjs';
import { log } from './ws-util.mjs';

const HOME_SLUG = 'siyawat';
let syncing = false;

/** Creates workspace #1 the first time it is needed. Returns its id. */
export function ensureHome() {
  const have = homeId(); if (have) return have;
  let row = db.prepare('SELECT id FROM workspaces WHERE slug=?').get(HOME_SLUG), id;
  const t = now();
  if (row) id = row.id; else { id = rid(); db.prepare('INSERT INTO workspaces(id,slug,name,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, HOME_SLUG, 'Siyawat Consultancy (own site)', 'active', t, t); }
  db.prepare("UPDATE workspaces SET status='active' WHERE id=?").run(id);
  let h;
  try { h = open(id, !row); }
  catch (e) {
    if (!row) db.prepare('DELETE FROM workspaces WHERE id=?').run(id);
    throw e;
  }
  kvSet('home_workspace', id);
  for (const [k, v] of [['website', CONFIG.baseUrl], ['contact_name', 'Dipuraj Thapa'], ['contact_email', BIZ.email], ['industry', 'Technology and AI consulting'], ['plan', 'Own business']]) h.prepare('INSERT OR IGNORE INTO profile(k,v) VALUES(?,?)').run(k, v);
  h.prepare("INSERT OR IGNORE INTO settings(k,v) VALUES('main',?)").run(JSON.stringify({ sla_hours: BIZ.replyHours, sources: ['website', 'booking', 'referral', 'linkedin', 'whatsapp', 'event', 'manual'] }));
  log(h, 'home-created', null, 'Siyawat workspace created');
  ownerAudit('home-workspace-created', id);
  return id;
}

// ---------- status mapping ----------
const MAIN_TO_HOME = { new: 'new', contacted: 'contacted', deferred: 'nurture', qualified: 'qualified', unsuitable: 'unqualified' };
const HOME_TO_MAIN = { new: 'new', contacted: 'contacted', nurture: 'deferred', qualified: 'qualified', unqualified: 'unsuitable' };
const leadIdOf = c => c?.ext_ref?.startsWith('lead:') ? c.ext_ref.slice(5) : null;
function mainStatusFor(h, c) {
  const deals = h.prepare('SELECT stage FROM deals WHERE contact_id=?').all(c.id).map(d => d.stage);
  if (deals.includes('won')) return 'won';
  if (deals.some(s => s === 'proposal' || s === 'negotiation')) return 'proposal';
  if (deals.length && deals.every(s => s === 'lost')) return 'lost';
  return deals.length ? 'qualified' : (HOME_TO_MAIN[c.stage] || 'qualified');
}
function pushStatus(h, c, note) {
  const id = leadIdOf(c); if (!id || syncing) return;
  const st = mainStatusFor(h, c);
  // a returning person has several intake rows; every one follows the CRM record
  const ids = new Set([id, ...db.prepare('SELECT id FROM leads WHERE lower(email)=?').all(norm(c.email || '')).map(r => r.id)]);
  for (const lid of ids) { const cur = db.prepare('SELECT status FROM leads WHERE id=?').get(lid)?.status; if (cur && (cur !== st || (note && lid === id))) setLeadStatus(lid, st, lid === id ? (note || null) : null); }
}
const isHomeH = h => { const id = homeId(); return !!id && open(id) === h; };
hooks.leadStatus = (h, c, to) => { if (!isHomeH(h)) return; const fresh = h.prepare('SELECT * FROM contacts WHERE id=?').get(c.id); if (fresh) pushStatus(h, { ...fresh, stage: to }); };
hooks.dealStage = (h, d) => { if (!isHomeH(h) || !d.contact_id) return; const c = h.prepare('SELECT * FROM contacts WHERE id=?').get(d.contact_id); if (c) pushStatus(h, c); };
hooks.leadErased = (h, c) => { if (!isHomeH(h)) return; const id = leadIdOf(c); if (id) db.prepare("UPDATE leads SET notes=COALESCE(notes,'')||char(10)||'Removed from the CRM workspace' WHERE id=?").run(id); };

// ---------- reconcile ----------
const cur = k => Number(kvGet(k) || 0);
/** Copies new leads and bookings into the workspace and carries legacy status changes across. Safe to run as often as you like. */
export function reconcile(at = now()) {
  const id = ensureHome(), h = open(id), out = { leads: 0, statuses: 0, bookings: 0, errors: 0 };
  syncing = true;
  try {
    for (const l of db.prepare('SELECT * FROM leads WHERE created_at>? ORDER BY created_at LIMIT 300').all(cur('home_lead_cursor'))) {
      try {
        if (!h.prepare('SELECT 1 FROM contacts WHERE ext_ref=?').get('lead:' + l.id)) {
          const sub = db.prepare('SELECT marketing_active FROM subscribers WHERE email=?').get(l.email);
          const extra = [l.service && `Service: ${l.service}${l.tier ? ' (' + l.tier + ')' : ''}`, l.budget && `Budget: ${l.budget}`, l.timeline && `Timeline: ${l.timeline}`, l.region && `Region: ${l.region}`, `Score: ${l.priority} (${l.score})`, l.page && `Page: ${l.page}`].filter(Boolean).join('\n');
          const r = addLead(h, { name: l.name, email: l.email, phone: l.phone, company: l.company, source: l.source === 'booking' ? 'booking' : (l.utm_source || 'website'), campaign: l.utm_campaign, medium: l.utm_medium,
            message: `${l.message}\n\n${extra}`, ext_ref: 'lead:' + l.id, consent_marketing: !!sub?.marketing_active, sla_due_at: l.created_at + BIZ.replyHours * 3600e3 }, { source: 'website' });
          if (!r.duplicate) { const st = MAIN_TO_HOME[l.status]; if (st && st !== 'new') h.prepare('UPDATE contacts SET stage=?,first_response_at=COALESCE(first_response_at,?),sla_state=?  WHERE id=?').run(st, l.first_contact_at || l.updated_at, 'met', r.id); }
          else h.prepare('UPDATE contacts SET ext_ref=COALESCE(ext_ref,?) WHERE id=?').run('lead:' + l.id, r.id); // a returning person keeps one record
          out.leads++;
        }
        kvSet('home_lead_cursor', l.created_at);
      } catch (e) { out.errors++; console.error('home sync lead failed', l.id, e.message); break; }
    }
    // legacy status changes (made in the old admin API) flow into the workspace
    const upd = cur('home_lead_upd_cursor');
    for (const l of db.prepare('SELECT id,status,updated_at,first_contact_at FROM leads WHERE updated_at>? AND created_at<=? ORDER BY updated_at LIMIT 300').all(upd, cur('home_lead_cursor'))) {
      const c = h.prepare('SELECT * FROM contacts WHERE ext_ref=?').get('lead:' + l.id), st = MAIN_TO_HOME[l.status];
      if (c && st && c.stage !== st && c.stage !== 'converted') { updateLead(h, c, { stage: st }); out.statuses++; }
      kvSet('home_lead_upd_cursor', l.updated_at);
    }
    if (!upd) kvSet('home_lead_upd_cursor', Math.max(cur('home_lead_upd_cursor'), 0));
    // bookings become meetings on the person's timeline and a preparation task
    for (const b of db.prepare('SELECT * FROM bookings WHERE updated_at>? ORDER BY updated_at LIMIT 300').all(cur('home_booking_cursor'))) {
      try {
        let c = (b.lead_id && h.prepare('SELECT * FROM contacts WHERE ext_ref=?').get('lead:' + b.lead_id)) || h.prepare('SELECT * FROM contacts WHERE lower(email)=?').get(norm(b.email));
        if (!c) { const r = addLead(h, { name: b.name, email: b.email, phone: b.phone, company: b.company, source: 'booking', ext_ref: b.lead_id ? 'lead:' + b.lead_id : 'booking:' + b.id }, { source: 'booking' }); c = h.prepare('SELECT * FROM contacts WHERE id=?').get(r.id); }
        const mark = `[bk:${b.id}:${b.status}:${b.seq}:${b.start_utc}]`;
        if (!h.prepare('SELECT 1 FROM interactions WHERE contact_id=? AND body LIKE ?').get(c.id, `%${mark}%`)) {
          const when = new Date(b.start_utc + 4 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' Dubai';
          const subject = b.status === 'cancelled' ? `Call cancelled (${when})` : b.status === 'completed' ? `Call completed (${when})` : `Call booked for ${when} by ${b.channel}`;
          h.prepare('INSERT INTO interactions(id,contact_id,kind,direction,subject,body,created_at) VALUES(?,?,?,?,?,?,?)').run(rid(), c.id, 'meeting', 'in', subject, `${mark}\n${b.note || ''}`.trim(), at);
        }
        const key = `booking:${b.id}`;
        if (b.status === 'confirmed') {
          h.prepare('INSERT INTO tasks(id,contact_id,title,due_at,priority,auto_key,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(auto_key) WHERE auto_key IS NOT NULL DO UPDATE SET due_at=excluded.due_at,done_at=NULL').run(rid(), c.id, `Prepare for the call with ${b.name}`, b.start_utc - 3600e3, 'high', key, at);
        } else h.prepare('UPDATE tasks SET done_at=COALESCE(done_at,?) WHERE auto_key=?').run(at, key);
        out.bookings++; kvSet('home_booking_cursor', b.updated_at);
      } catch (e) { out.errors++; console.error('home sync booking failed', b.id, e.message); break; }
    }
  } finally { syncing = false; }
  return out;
}
/** Right after a lead or booking is saved. Never throws: the hourly tick repeats it if this fails. */
export function syncNow() { try { return reconcile(); } catch (e) { console.error('home sync failed', e.message); return null; } }
/** Part of the erase request: removes the person from the workspace as well. */
export function eraseHomeEmail(email) {
  const id = homeId(); if (!id) return 0; const h = open(id), e = norm(email); let n = 0;
  for (const c of h.prepare('SELECT * FROM contacts WHERE lower(email)=?').all(e)) { deleteLead(h, c); n++; }
  return n;
}

// ---------- routes only workspace #1 has ----------
function subscriberStats() {
  const n = sql => db.prepare(sql).get().n;
  return { total: n('SELECT COUNT(*) n FROM subscribers'), pending: n('SELECT COUNT(*) n FROM subscribers WHERE confirmed_at IS NULL'), newsletter_active: n('SELECT COUNT(*) n FROM subscribers WHERE newsletter_active=1'), marketing_active: n('SELECT COUNT(*) n FROM subscribers WHERE marketing_active=1') };
}
function health(at = now()) {
  const q = sql => db.prepare(sql).all();
  return {
    email: { mode: CONFIG.emailMode, configured: HAS_EMAIL, queued: q("SELECT COUNT(*) n FROM outbox WHERE status='queued'")[0].n, failed: q("SELECT COUNT(*) n FROM outbox WHERE status IN ('failed','dead')")[0].n,
      last_errors: q("SELECT type,last_error,updated_at FROM outbox WHERE status IN ('failed','dead') ORDER BY updated_at DESC LIMIT 5").map(r => ({ ...r, last_error: String(r.last_error || '').slice(0, 120) })) },
    webhook: { configured: /^https?:\/\//.test(env.LEAD_WEBHOOK_URL || ''), signed: !!env.LEAD_WEBHOOK_SECRET || undefined },
    sync: { lead_cursor: cur('home_lead_cursor'), unsynced_leads: db.prepare('SELECT COUNT(*) n FROM leads WHERE created_at>?').get(cur('home_lead_cursor')).n, unsynced_bookings: db.prepare('SELECT COUNT(*) n FROM bookings WHERE updated_at>?').get(cur('home_booking_cursor')).n },
    broadcast_approved: !!CONFIG.broadcastApproved, ics: 'Booking emails carry an .ics calendar file that opens in Google Calendar', whatsapp: 'Click-to-chat links only (no WhatsApp Business API)',
    at,
  };
}
registerRoutes(async c => {
  const { m, seg, url, ok, body, bad } = c;
  if (c.same(seg, ['health']) && m === 'GET') return ok(health()), true;
  if (c.same(seg, ['sync']) && m === 'POST') { const r = reconcile(); c.audit('home-sync-run', JSON.stringify(r)); return ok(r), true; }
  if (c.same(seg, ['newsletter']) && m === 'GET') return ok({ stats: subscriberStats(), approved: !!CONFIG.broadcastApproved, recent: db.prepare('SELECT subject,recipients,created_at FROM broadcasts ORDER BY created_at DESC LIMIT 10').all() }), true;
  if (c.same(seg, ['newsletter', 'subscribers']) && m === 'GET') {
    const rows = db.prepare("SELECT email,newsletter_active,marketing_active,confirmed_at,source,created_at FROM subscribers ORDER BY created_at DESC LIMIT 500").all();
    return ok({ subscribers: rows }), true;
  }
  if (c.same(seg, ['newsletter', 'broadcast']) && m === 'POST') {
    const b = await body(), r = broadcast({ subject: String(b.subject || '').trim(), body: String(b.body || '').trim(), dryRun: b.dryRun !== false, confirm: String(b.confirm || '') });
    c.audit(r.dryRun ? 'broadcast-dry-run' : 'broadcast-sent', `${r.recipients} recipients`); return ok(r), true;
  }
  return false;
});

/** The hourly work for workspace #1: copy new leads and bookings in, publish due content, run the follow-up rules. */
export function homeTick(at = now()) {
  const sync = reconcile(at), h = open(ensureHome());
  const published = publishDue(h, at);
  let rules = null; if (at - cur('home_rules_last') > 3600e3) { rules = runRules(h, at); kvSet('home_rules_last', at); }
  return { sync, published, rules };
}
