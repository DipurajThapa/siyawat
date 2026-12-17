// Lead capture: validation lists, scoring, storage, timeline events and the automatic notifications.
import { db, env, BIZ, OWNER_TO, CONFIG, rid, sha, now, tx, queue, leadEvent, hmac } from './core.mjs';

export const OPT = {
  service: ['marketing', 'lead-generation', 'branding', 'websites', 'software', 'ai-automation', 'unsure'],
  region: ['UAE', 'India', 'Europe', 'USA', 'Other'], budget: ['', 'lt5k', '5to15k', '15to40k', 'gt40k', 'unsure'],
  timeline: ['', 'asap', '3months', 'later', 'exploring'], tier: ['', 'basic', 'standard', 'advanced'], reply: ['email', 'call'],
};
export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost', 'deferred', 'unsuitable'];

export function scoreLead(l) {
  let s = 0; const why = [];
  const add = (n, r) => { s += n; why.push(`${r} (+${n})`); };
  const b = { gt40k: 3, '15to40k': 3, '5to15k': 2, lt5k: 1 }[l.budget]; if (b) add(b, `budget ${l.budget}`);
  const t = { asap: 3, '3months': 2, later: 1 }[l.timeline]; if (t) add(t, `timeline ${l.timeline}`);
  if (l.service && l.service !== 'unsure') add(1, 'specific service chosen');
  if (l.tier) add(1, 'package level chosen');
  if ((l.message || '').length >= 80) add(1, 'detailed brief');
  if (l.phone) add(1, 'phone given'); if (l.company) add(1, 'company given');
  if (['UAE', 'India'].includes(l.region)) add(1, 'target market');
  if (l.booked) add(3, 'call booked');
  return { score: s, priority: s >= 8 ? 'hot' : s >= 5 ? 'warm' : 'cold', reasons: why };
}

const SVC = { marketing: 'Marketing', 'lead-generation': 'Lead generation', branding: 'Branding', websites: 'Websites', software: 'Software', 'ai-automation': 'AI and automation', unsure: 'Not sure yet' };
export const svcName = s => SVC[s] || s || '';

/** Store a lead and fire its automation. l: validated fields. Returns {id, duplicate, priority}. */
export function createLead(l) {
  const key = sha(l.email + '|' + (l.message || '').toLowerCase());
  const dup = db.prepare('SELECT id,priority FROM leads WHERE dedupe_key=? AND created_at>?').get(key, now() - 10 * 60000);
  if (dup) return { id: dup.id, duplicate: true, priority: dup.priority };
  const sc = scoreLead(l), id = rid(), t = now();
  db.prepare(`INSERT INTO leads(id,name,email,company,phone,service,tier,region,budget,timeline,reply_pref,message,source,page,utm_source,utm_medium,utm_campaign,marketing_requested,score,priority,score_reasons,dedupe_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, l.name, l.email, l.company || '', l.phone || '', l.service || 'unsure', l.tier || '', l.region || 'Other', l.budget || '', l.timeline || '', l.reply || 'email', l.message, l.source || 'direct', l.page || '', l.utm_source || '', l.utm_medium || '', l.utm_campaign || '', 0, sc.score, sc.priority, JSON.stringify(sc.reasons), key, t, t);
  leadEvent(id, 'created', `${l.source || 'direct'}, ${sc.priority} (${sc.score})`);
  announceLead(id, l, sc);
  return { id, duplicate: false, priority: sc.priority };
}

function announceLead(id, l, sc) {
  const ref = id.slice(0, 8).toUpperCase();
  // One acknowledgement per address per hour, so the form cannot be used to mail someone else repeatedly.
  const recentAck = db.prepare("SELECT 1 FROM outbox WHERE email=? AND type='lead-ack' AND created_at>?").get(l.email, Date.now() - 3600e3);
  if (l.source !== 'booking' && !recentAck) {
    queue(null, l.email, 'lead-ack', 'We have your enquiry', `Hello ${l.name},\n\nThank you for contacting ${BIZ.brand}. We have saved your enquiry (reference ${ref}).\n\nWe will reply by email within ${BIZ.replyHours} hours with a suggested next step.\n\nPrefer to talk first? Pick a time that suits you: ${CONFIG.baseUrl}/book/\n\n${BIZ.name}\n${BIZ.email} | ${BIZ.phone}`, 0, { refId: id, dedupe: `ack:${id}` });
    leadEvent(id, 'ack_queued', l.email);
  }
  if (l.source !== 'booking') queue(null, OWNER_TO, 'lead', `[${sc.priority.toUpperCase()}] New ${l.source === 'booking' ? 'booking lead' : 'enquiry'} ${ref}: ${svcName(l.service)}`,
    `Priority: ${sc.priority} (${sc.score})\n${sc.reasons.join(', ')}\n\nName: ${l.name}\nEmail: ${l.email}\nCompany: ${l.company || ''}\nPhone: ${l.phone || ''}\nService: ${svcName(l.service)} ${l.tier || ''}\nRegion: ${l.region}\nBudget: ${l.budget || ''}\nTimeline: ${l.timeline || ''}\nReply by: ${l.reply || 'email'}\nSource: ${l.source}\n\n${l.message}\n\nReply within ${BIZ.replyHours} hours of ${new Date().toUTCString()}.`, 0, { refId: id, dedupe: `owner:${id}` });
  if (l.source !== 'booking') leadEvent(id, 'owner_notified', OWNER_TO);
  if (env.LEAD_WEBHOOK_URL && /^https?:\/\//.test(env.LEAD_WEBHOOK_URL))
    queue(null, env.LEAD_WEBHOOK_URL, 'webhook', 'lead.created', JSON.stringify({ event: 'lead.created', id, priority: sc.priority, score: sc.score, source: l.source, service: l.service, region: l.region, email: l.email, name: l.name, createdAt: new Date().toISOString() }), 0, { refId: id, dedupe: `hook:${id}` });
}

/** Owner changes a lead's status. Records the timeline and stops the service level clock. */
export function setLeadStatus(id, status, note) {
  const row = db.prepare('SELECT status,first_contact_at FROM leads WHERE id=?').get(id);
  if (!row) return false;
  const t = now();
  db.prepare('UPDATE leads SET status=COALESCE(?,status),notes=CASE WHEN ? IS NULL THEN notes ELSE COALESCE(notes,\'\')||char(10)||? END,first_contact_at=CASE WHEN ? IS NOT NULL AND ?!=\'new\' AND first_contact_at IS NULL THEN ? ELSE first_contact_at END,updated_at=? WHERE id=?')
    .run(status || null, note || null, note || null, status || null, status || 'new', t, t, id);
  if (status && status !== row.status) leadEvent(id, 'status', `${row.status} to ${status}`);
  if (note) leadEvent(id, 'note', note);
  return true;
}
