// CRM for one workspace (one client database): leads and contacts, organizations, deals, interactions, tasks, views, templates,
// settings, assignment, response-time rules, import and export, dashboard and reports. Everything takes the workspace handle `h`,
// so no function can reach another client's data. Nothing here sends email: follow-ups become tasks for a human.
import { now, rid, norm, validEmail, clean, httpErr, json } from './core.mjs';
import { DAY, HEX32, log, optStr, intIn, dateIn, monthRange, thisMonth, csvCell, parseCsv, slugify, listPage } from './ws-util.mjs';

export const LEAD_STATUSES = ['new', 'contacted', 'nurture', 'qualified', 'unqualified', 'converted'];
export const DEAL_STAGES = ['qualification', 'meeting', 'proposal', 'negotiation', 'won', 'lost'];
const PROB = { qualification: 20, meeting: 40, proposal: 60, negotiation: 80, won: 100, lost: 0 };
export const INTERACTION_KINDS = ['note', 'call', 'email', 'whatsapp', 'meeting', 'comment'];
const OUTBOUND = ['call', 'email', 'whatsapp', 'meeting'];
const PRIORITIES = ['low', 'medium', 'high'];
/** Other modules (home sync) register callbacks here. They run after the CRM change is saved and may never break it. */
export const hooks = { leadStatus: null, dealStage: null, leadErased: null };
const fire = (name, ...a) => { try { hooks[name]?.(...a); } catch (e) { console.error('hook failed', name, e.message); } };

// ---------- settings ----------
const DEFAULTS = {
  sla_hours: 24, stale_days: 7, proposal_followup_days: 3, assignment: 'none', team: [], currency: 'AED',
  sources: ['website', 'referral', 'linkedin', 'instagram', 'whatsapp', 'event', 'cold-outreach', 'manual'],
  lost_reasons: ['Price', 'Timing', 'Chose a competitor', 'No response', 'Not a fit'],
  onboarding_tasks: ['Send the welcome message and confirm scope', 'Collect access and brand assets', 'Agree the first month plan', 'Schedule the kick-off call', 'Confirm invoicing details'],
  custom_fields: [], rr_cursor: 0,
};
export function getSettings(h) {
  const r = h.prepare("SELECT v FROM settings WHERE k='main'").get(); let v = {}; try { v = r ? JSON.parse(r.v) : {}; } catch {}
  return { ...DEFAULTS, ...v };
}
const strList = (a, max, len) => (Array.isArray(a) ? a : []).map(x => clean(x, len)).filter(Boolean).slice(0, max);
export function saveSettings(h, b) {
  const s = getSettings(h), n = { ...s };
  if (b.sla_hours !== undefined) n.sla_hours = intIn(b.sla_hours, 1, 720, 24);
  if (b.stale_days !== undefined) n.stale_days = intIn(b.stale_days, 1, 90, 7);
  if (b.proposal_followup_days !== undefined) n.proposal_followup_days = intIn(b.proposal_followup_days, 1, 60, 3);
  if (b.assignment !== undefined) { if (!['none', 'round_robin', 'least_open'].includes(b.assignment)) throw httpErr(400, 'Unknown assignment rule.'); n.assignment = b.assignment; }
  if (b.team !== undefined) n.team = strList(b.team, 20, 60);
  if (b.sources !== undefined) n.sources = strList(b.sources, 30, 40).map(x => x.toLowerCase());
  if (b.lost_reasons !== undefined) n.lost_reasons = strList(b.lost_reasons, 20, 60);
  if (b.onboarding_tasks !== undefined) n.onboarding_tasks = strList(b.onboarding_tasks, 15, 120);
  if (b.currency !== undefined) n.currency = clean(b.currency, 5).toUpperCase() || 'AED';
  if (b.custom_fields !== undefined) {
    n.custom_fields = (Array.isArray(b.custom_fields) ? b.custom_fields : []).slice(0, 12).map(f => {
      const label = clean(f?.label, 40), type = ['text', 'number', 'select'].includes(f?.type) ? f.type : 'text';
      if (!label) throw httpErr(400, 'Every custom field needs a label.');
      return { key: slugify(f.key || label, 'field').replace(/-/g, '_').slice(0, 30), label, type, options: type === 'select' ? strList(f.options, 20, 40) : [] };
    });
  }
  if (!Array.isArray(n.team)) n.team = [];
  h.prepare("INSERT INTO settings(k,v) VALUES('main',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(n));
  return n;
}
function pickAssignee(h, s) {
  if (!s.team.length || s.assignment === 'none') return null;
  if (s.assignment === 'round_robin') { const i = (s.rr_cursor || 0) % s.team.length; saveCursor(h, s, i + 1); return s.team[i]; }
  const open = n => h.prepare("SELECT (SELECT COUNT(*) FROM contacts WHERE assigned_to=? AND stage IN ('new','contacted','nurture','qualified')) + (SELECT COUNT(*) FROM deals WHERE assigned_to=? AND stage NOT IN ('won','lost')) n").get(n, n).n;
  return s.team.map(n => [n, open(n)]).sort((a, b) => a[1] - b[1])[0][0];
}
function saveCursor(h, s, cursor) { h.prepare("INSERT INTO settings(k,v) VALUES('main',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({ ...s, rr_cursor: cursor })); }
function customIn(h, v, current = {}) {
  const defs = getSettings(h).custom_fields, out = { ...current };
  for (const f of defs) {
    if (v?.[f.key] === undefined) continue; const x = v[f.key];
    if (x === '' || x === null) { delete out[f.key]; continue; }
    if (f.type === 'number') { const n = Number(x); if (!Number.isFinite(n)) throw httpErr(400, `${f.label} must be a number.`); out[f.key] = n; }
    else if (f.type === 'select') { if (!f.options.includes(String(x))) throw httpErr(400, `${f.label} must be one of the listed options.`); out[f.key] = String(x); }
    else out[f.key] = clean(x, 200);
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

// ---------- organizations ----------
export function upsertOrg(h, name, extra = {}) {
  name = clean(name, 120); if (!name) return null;
  const hit = h.prepare('SELECT id FROM organizations WHERE lower(name)=lower(?)').get(name); if (hit) return hit.id;
  const id = rid(), t = now();
  h.prepare('INSERT INTO organizations(id,name,website,industry,size,city,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, name, optStr(extra.website, 160), optStr(extra.industry, 80), optStr(extra.size, 40), optStr(extra.city, 80), optStr(extra.notes, 1000, true), t, t);
  log(h, 'org-added', id, name); return id;
}

// ---------- leads and contacts ----------
const LEAD_SELECT = `SELECT c.*, o.name AS organization_name,
  (SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id AND d.stage='won') AS won_deals,
  (SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id AND d.stage NOT IN ('won','lost')) AS open_deals,
  (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.contact_id=c.id AND d.stage NOT IN ('won','lost')) AS open_value
  FROM contacts c LEFT JOIN organizations o ON o.id=c.organization_id`;
const lifecycle = c => c.won_deals > 0 ? 'customer' : c.open_deals > 0 ? 'prospect' : c.stage === 'unqualified' ? 'closed' : 'lead';
const shape = c => ({ ...c, lifecycle: lifecycle(c), custom: c.custom ? JSON.parse(c.custom) : {} });

export function addLead(h, b, { source = 'manual' } = {}) {
  const name = clean(b.name, 120), email = b.email ? norm(b.email) : null;
  if (!name) throw httpErr(400, 'Name is required.');
  if (email && !validEmail(email)) throw httpErr(400, 'Email is not valid.');
  const t = now(), ext = b.ext_ref ? clean(b.ext_ref, 64) : null;
  let dup = ext ? h.prepare('SELECT id FROM contacts WHERE ext_ref=?').get(ext) : null;
  if (!dup && email) dup = h.prepare('SELECT id FROM contacts WHERE lower(email)=?').get(email);
  if (dup) { // the same person again: keep one record, add the new message to the history
    if (b.message) h.prepare('INSERT INTO interactions(id,contact_id,kind,direction,subject,body,created_at) VALUES(?,?,?,?,?,?,?)').run(rid(), dup.id, 'note', 'in', 'Repeat enquiry', clean(b.message, 4000, true), t);
    h.prepare('UPDATE contacts SET last_touch_at=?,updated_at=? WHERE id=?').run(t, t, dup.id); log(h, 'lead-repeat', dup.id, name);
    return { id: dup.id, duplicate: true };
  }
  const s = getSettings(h), id = rid();
  const assigned = optStr(b.assigned_to, 60) || pickAssignee(h, s), org = b.company ? upsertOrg(h, b.company) : null;
  const slaDue = b.sla_due_at ? dateIn(b.sla_due_at) : t + s.sla_hours * 3600e3;
  h.prepare(`INSERT INTO contacts(id,name,email,phone,company,source,stage,value,created_at,updated_at,last_touch_at,organization_id,assigned_to,campaign,medium,ext_ref,custom,consent_marketing,sla_due_at,sla_state)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, name, email, optStr(b.phone, 40), optStr(b.company, 120), (clean(b.source || source, 40) || source).toLowerCase(), 'new', intIn(b.value, 0, 1e9), t, t, t, org, assigned,
    optStr(b.campaign, 80), optStr(b.medium, 40), ext, customIn(h, b.custom), b.consent_marketing ? 1 : 0, slaDue, 'open');
  if (b.message) h.prepare('INSERT INTO interactions(id,contact_id,kind,direction,subject,body,created_at) VALUES(?,?,?,?,?,?,?)').run(rid(), id, 'note', 'in', 'Enquiry', clean(b.message, 4000, true), t);
  h.prepare('INSERT OR IGNORE INTO tasks(id,contact_id,title,due_at,priority,assigned_to,auto_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(rid(), id, `Reply to ${name}`, slaDue, 'high', assigned, `reply:${id}`, t);
  log(h, 'lead-added', id, `${name} via ${source}`); return { id, duplicate: false };
}

export function listLeads(h, q) {
  const w = [], a = [], num = (k, lo, hi, d) => intIn(q.get(k), lo, hi, d);
  const eq = (col, k) => { const v = q.get(k); if (v) { w.push(`${col}=?`); a.push(v); } };
  const st = q.get('stage'); if (st) { if (!LEAD_STATUSES.includes(st)) throw httpErr(400, 'Unknown status.'); w.push('c.stage=?'); a.push(st); }
  eq('c.source', 'source'); eq('c.campaign', 'campaign'); eq('c.assigned_to', 'assigned');
  if (HEX32.test(q.get('org') || '')) { w.push('c.organization_id=?'); a.push(q.get('org')); }
  const lc = q.get('lifecycle');
  if (lc === 'customer') w.push('(SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id AND d.stage=\'won\')>0');
  else if (lc === 'prospect') w.push("(SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id AND d.stage NOT IN ('won','lost'))>0 AND (SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id AND d.stage='won')=0");
  else if (lc === 'lead') w.push("(SELECT COUNT(*) FROM deals d WHERE d.contact_id=c.id)=0 AND c.stage!='unqualified'");
  if (q.get('sla') === 'breached') w.push("c.sla_state='breached'"); else if (q.get('sla') === 'due') w.push("c.sla_state='open' AND c.sla_due_at<?"), a.push(now() + 4 * 3600e3);
  const from = q.get('from') ? dateIn(q.get('from')) : null, to = q.get('to') ? dateIn(q.get('to')) : null;
  if (from) { w.push('c.created_at>=?'); a.push(from); } if (to) { w.push('c.created_at<?'); a.push(to); }
  const qq = clean(q.get('q') || '', 80);
  if (qq) { const l = '%' + qq.replace(/[\\%_]/g, '\\$&') + '%'; w.push("(c.name LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.company LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\')"); a.push(l, l, l, l); }
  const cols = { name: 'c.name', created_at: 'c.created_at', updated_at: 'c.updated_at', value: 'c.value', last_touch_at: 'c.last_touch_at', status: 'c.stage', source: 'c.source', sla_due_at: 'c.sla_due_at' };
  const sort = (Object.hasOwn(cols, q.get('sort') || '') && cols[q.get('sort')]) || 'c.updated_at', dir = q.get('dir') === 'asc' ? 'ASC' : 'DESC';
  const where = w.length ? ' WHERE ' + w.join(' AND ') : '', limit = num('limit', 1, 500, 200), offset = num('offset', 0, 1e6, 0);
  const total = h.prepare(`SELECT COUNT(*) n FROM contacts c${where}`).get(...a).n;
  const rows = h.prepare(`${LEAD_SELECT}${where} ORDER BY ${sort} ${dir}, c.id LIMIT ? OFFSET ?`).all(...a, limit, offset).map(shape);
  return { contacts: rows, total, statuses: LEAD_STATUSES };
}

export function leadFull(h, id) {
  const c = h.prepare(`${LEAD_SELECT} WHERE c.id=?`).get(id); if (!c) return null;
  return { ...shape(c),
    interactions: h.prepare('SELECT * FROM interactions WHERE contact_id=? ORDER BY created_at DESC LIMIT 300').all(id),
    tasks: h.prepare('SELECT id,title,due_at,done_at,priority,assigned_to,deal_id FROM tasks WHERE contact_id=? ORDER BY (done_at IS NOT NULL), due_at IS NULL, due_at').all(id),
    deals: h.prepare('SELECT id,title,stage,value,probability,expected_close,closed_at FROM deals WHERE contact_id=? ORDER BY created_at DESC').all(id) };
}

function firstResponse(h, c, t) {
  if (c.first_response_at) return {};
  return { first_response_at: t, sla_state: c.sla_due_at && t > c.sla_due_at ? 'breached' : 'met' };
}
export function updateLead(h, c, b) {
  const t = now(), set = {}, from = c.stage;
  if (b.stage !== undefined) { if (!LEAD_STATUSES.includes(b.stage)) throw httpErr(400, 'Unknown status.'); set.stage = b.stage; if (b.stage !== 'new') Object.assign(set, firstResponse(h, c, t)); }
  if (b.name !== undefined) { set.name = clean(b.name, 120); if (!set.name) throw httpErr(400, 'Name cannot be empty.'); }
  if (b.email !== undefined) { set.email = b.email ? norm(b.email) : null; if (set.email && !validEmail(set.email)) throw httpErr(400, 'Email is not valid.'); }
  for (const [k, mx] of [['phone', 40], ['campaign', 80], ['medium', 40], ['assigned_to', 60]]) if (b[k] !== undefined) set[k] = optStr(b[k], mx);
  if (b.source !== undefined) set.source = (optStr(b.source, 40) || 'manual').toLowerCase();
  if (b.value !== undefined) set.value = intIn(b.value, 0, 1e9);
  if (b.consent_marketing !== undefined) set.consent_marketing = b.consent_marketing ? 1 : 0;
  if (b.company !== undefined) { set.company = optStr(b.company, 120); set.organization_id = set.company ? upsertOrg(h, set.company) : null; }
  if (b.organization_id !== undefined && HEX32.test(b.organization_id || '') && h.prepare('SELECT 1 FROM organizations WHERE id=?').get(b.organization_id)) set.organization_id = b.organization_id;
  if (b.custom !== undefined) set.custom = customIn(h, b.custom, c.custom ? JSON.parse(c.custom) : {});
  const keys = Object.keys(set); if (keys.length) h.prepare(`UPDATE contacts SET ${keys.map(k => k + '=?').join(',')},updated_at=?,last_touch_at=? WHERE id=?`).run(...keys.map(k => set[k]), t, t, c.id);
  if (set.stage && set.stage !== from) { log(h, 'lead-status', c.id, `${from}>${set.stage}`); fire('leadStatus', h, c, set.stage, from); }
  return leadFull(h, c.id);
}

export function addInteraction(h, parent, b) {
  const kind = String(b.kind || 'note'); if (!INTERACTION_KINDS.includes(kind)) throw httpErr(400, 'Unknown interaction type.');
  const text = clean(b.body, 4000, true), subject = optStr(b.subject, 200);
  if (!text && !subject) throw httpErr(400, 'Write something first.');
  const dir = ['in', 'out'].includes(b.direction) ? b.direction : (OUTBOUND.includes(kind) ? 'out' : null), t = now();
  h.prepare('INSERT INTO interactions(id,contact_id,deal_id,kind,direction,subject,body,outcome,duration_min,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(rid(), parent.contact_id || null, parent.deal_id || null, kind, dir, subject, text, optStr(b.outcome, 100), b.duration_min == null ? null : intIn(b.duration_min, 0, 1440), t);
  const cid = parent.contact_id || (parent.deal_id ? h.prepare('SELECT contact_id FROM deals WHERE id=?').get(parent.deal_id)?.contact_id : null);
  if (cid) {
    const c = h.prepare('SELECT * FROM contacts WHERE id=?').get(cid);
    if (c) {
      const set = { last_touch_at: t, updated_at: t };
      if (dir === 'out' && OUTBOUND.includes(kind)) { Object.assign(set, firstResponse(h, c, t)); if (c.stage === 'new') set.stage = 'contacted'; }
      h.prepare(`UPDATE contacts SET ${Object.keys(set).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(set), cid);
      if (set.stage) fire('leadStatus', h, c, 'contacted', 'new');
    }
  }
  if (parent.deal_id) h.prepare('UPDATE deals SET last_touch_at=?,updated_at=? WHERE id=?').run(t, t, parent.deal_id);
}

export function deleteLead(h, c, { keepTasks = false } = {}) {
  h.exec('SAVEPOINT delete_lead');
  try {
    const where = 'contact_id=? OR deal_id IN (SELECT id FROM deals WHERE contact_id=?)';
    const tasks = keepTasks
      ? h.prepare('UPDATE tasks SET contact_id=CASE WHEN contact_id=? THEN NULL ELSE contact_id END, deal_id=CASE WHEN deal_id IN (SELECT id FROM deals WHERE contact_id=?) THEN NULL ELSE deal_id END WHERE ' + where).run(c.id, c.id, c.id, c.id)
      : h.prepare('DELETE FROM tasks WHERE ' + where).run(c.id, c.id);
    h.prepare('DELETE FROM interactions WHERE ' + where).run(c.id, c.id);
    const dealIds = h.prepare('SELECT id FROM deals WHERE contact_id=?').all(c.id).map(x => x.id);
    h.prepare('DELETE FROM deals WHERE contact_id=?').run(c.id); h.prepare('DELETE FROM contacts WHERE id=?').run(c.id);
    for (const ref of [c.id, ...dealIds]) h.prepare('DELETE FROM activity WHERE ref=?').run(ref);
    if (c.organization_id && !h.prepare('SELECT 1 FROM contacts WHERE organization_id=?').get(c.organization_id) && !h.prepare('SELECT 1 FROM deals WHERE organization_id=?').get(c.organization_id)) h.prepare('DELETE FROM organizations WHERE id=?').run(c.organization_id);
    log(h, 'lead-deleted', null, 'A lead was deleted');
    h.exec('RELEASE delete_lead');
    return keepTasks ? Number(tasks.changes) : 0;
  } catch (err) {
    h.exec('ROLLBACK TO delete_lead; RELEASE delete_lead');
    throw err;
  }
}

// ---------- deals ----------
export function addDeal(h, b) {
  const t = now(), s = getSettings(h); let contact = null, org = null;
  if (b.contact_id) { contact = h.prepare('SELECT * FROM contacts WHERE id=?').get(HEX32.test(b.contact_id) ? b.contact_id : ''); if (!contact) throw httpErr(404, 'Lead not found.'); org = contact.organization_id; }
  if (b.organization_id && HEX32.test(b.organization_id) && h.prepare('SELECT 1 FROM organizations WHERE id=?').get(b.organization_id)) org = b.organization_id;
  const title = clean(b.title, 160) || (contact ? `${contact.company || contact.name} deal` : ''); if (!title) throw httpErr(400, 'Deal title is required.');
  const stage = b.stage || 'qualification'; if (!DEAL_STAGES.includes(stage) || stage === 'won' || stage === 'lost') throw httpErr(400, 'A new deal starts in an open stage.');
  const id = rid(), assigned = optStr(b.assigned_to, 60) || contact?.assigned_to || pickAssignee(h, s);
  h.prepare('INSERT INTO deals(id,title,contact_id,organization_id,stage,value,probability,expected_close,source,campaign,assigned_to,custom,created_at,updated_at,last_touch_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, title, contact?.id || null, org, stage, intIn(b.value ?? contact?.value, 0, 1e9), intIn(b.probability, 0, 100, PROB[stage]), dateIn(b.expected_close), contact?.source || optStr(b.source, 40), contact?.campaign || optStr(b.campaign, 80), assigned, customIn(h, b.custom), t, t, t);
  if (contact) { if (contact.stage !== 'converted') { h.prepare("UPDATE contacts SET stage='converted',updated_at=?,last_touch_at=? WHERE id=?").run(t, t, contact.id); const fr = firstResponse(h, contact, t); if (fr.first_response_at) h.prepare('UPDATE contacts SET first_response_at=?,sla_state=? WHERE id=?').run(fr.first_response_at, fr.sla_state, contact.id); fire('leadStatus', h, contact, 'converted', contact.stage); }
    h.prepare('INSERT INTO interactions(id,contact_id,deal_id,kind,subject,created_at) VALUES(?,?,?,?,?,?)').run(rid(), contact.id, id, 'note', 'Converted to deal: ' + title, t); }
  log(h, 'deal-added', id, title); return id;
}
export function setDealStage(h, d, stage, lostReason) {
  if (!DEAL_STAGES.includes(stage)) throw httpErr(400, 'Unknown stage.');
  if (stage === d.stage) return;
  const t = now(), s = getSettings(h), closing = stage === 'won' || stage === 'lost', reopen = !closing && (d.stage === 'won' || d.stage === 'lost');
  if (stage === 'lost') { lostReason = clean(lostReason, 100); if (!lostReason) throw httpErr(400, 'Say why the deal was lost.'); }
  h.prepare('UPDATE deals SET stage=?,probability=?,closed_at=?,lost_reason=?,updated_at=?,last_touch_at=? WHERE id=?')
    .run(stage, PROB[stage], closing ? t : null, stage === 'lost' ? lostReason : null, t, t, d.id);
  h.prepare('INSERT INTO interactions(id,contact_id,deal_id,kind,subject,created_at) VALUES(?,?,?,?,?,?)').run(rid(), d.contact_id, d.id, 'note', `Stage: ${d.stage} to ${stage}${lostReason && stage === 'lost' ? ' (' + lostReason + ')' : ''}`, t);
  log(h, 'deal-stage', d.id, `${d.stage}>${stage}`);
  const task = (title, due, key) => h.prepare('INSERT OR IGNORE INTO tasks(id,contact_id,deal_id,title,due_at,priority,assigned_to,auto_key,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(rid(), d.contact_id, d.id, title, due, 'medium', d.assigned_to, key, t);
  if (stage === 'proposal') task(`Follow up on the proposal: ${d.title}`, t + s.proposal_followup_days * DAY, `proposal:${d.id}`);
  if (stage === 'won') s.onboarding_tasks.forEach((x, i) => task(`Onboarding: ${x}`, t + (i + 1) * 2 * DAY, `onboard:${d.id}:${i}`));
  if (reopen) { h.prepare("DELETE FROM tasks WHERE deal_id=? AND auto_key LIKE 'onboard:%' AND done_at IS NULL").run(d.id); h.prepare("UPDATE tasks SET auto_key='old-'||auto_key WHERE deal_id=? AND auto_key LIKE 'onboard:%'").run(d.id); }
  fire('dealStage', h, d, stage, d.stage);
}
export function updateDeal(h, d, b) {
  const t = now(), set = {};
  if (b.title !== undefined) { set.title = clean(b.title, 160); if (!set.title) throw httpErr(400, 'Title cannot be empty.'); }
  if (b.value !== undefined) set.value = intIn(b.value, 0, 1e9);
  if (b.probability !== undefined) set.probability = intIn(b.probability, 0, 100);
  if (b.expected_close !== undefined) set.expected_close = dateIn(b.expected_close);
  if (b.assigned_to !== undefined) set.assigned_to = optStr(b.assigned_to, 60);
  if (b.custom !== undefined) set.custom = customIn(h, b.custom, d.custom ? JSON.parse(d.custom) : {});
  const keys = Object.keys(set); if (keys.length) h.prepare(`UPDATE deals SET ${keys.map(k => k + '=?').join(',')},updated_at=? WHERE id=?`).run(...keys.map(k => set[k]), t, d.id);
  if (b.stage !== undefined) setDealStage(h, { ...d, ...set }, b.stage, b.lost_reason);
  return h.prepare('SELECT * FROM deals WHERE id=?').get(d.id);
}
const DEAL_SELECT = `SELECT d.*, c.name AS contact_name, c.email AS contact_email, o.name AS organization_name FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id LEFT JOIN organizations o ON o.id=d.organization_id`;
export function listDeals(h, q) {
  const w = [], a = [];
  if (q.get('stage')) { if (!DEAL_STAGES.includes(q.get('stage'))) throw httpErr(400, 'Unknown stage.'); w.push('d.stage=?'); a.push(q.get('stage')); }
  for (const [k, c] of [['assigned', 'd.assigned_to'], ['source', 'd.source'], ['campaign', 'd.campaign']]) if (q.get(k)) { w.push(`${c}=?`); a.push(q.get(k)); }
  if (q.get('open') === '1') w.push("d.stage NOT IN ('won','lost')");
  const qq = clean(q.get('q') || '', 80); if (qq) { const l = '%' + qq.replace(/[\\%_]/g, '\\$&') + '%'; w.push("(d.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR o.name LIKE ? ESCAPE '\\')"); a.push(l, l, l); }
  const cols = { created_at: 'd.created_at', updated_at: 'd.updated_at', value: 'd.value', expected_close: 'd.expected_close', title: 'd.title' };
  const sort = (Object.hasOwn(cols, q.get('sort') || '') && cols[q.get('sort')]) || 'd.updated_at', dir = q.get('dir') === 'asc' ? 'ASC' : 'DESC';
  return { ...listPage(h, q, 'deals', DEAL_SELECT + (w.length ? ' WHERE ' + w.join(' AND ') : ''), sort + ' ' + dir + ', d.id', a), stages: DEAL_STAGES };
}
export function dealFull(h, id) {
  const d = h.prepare(`${DEAL_SELECT} WHERE d.id=?`).get(id); if (!d) return null;
  return { ...d, custom: d.custom ? JSON.parse(d.custom) : {}, interactions: h.prepare('SELECT * FROM interactions WHERE deal_id=? ORDER BY created_at DESC LIMIT 200').all(id),
    tasks: h.prepare('SELECT id,title,due_at,done_at,priority FROM tasks WHERE deal_id=? ORDER BY (done_at IS NOT NULL), due_at').all(id) };
}

// ---------- tasks ----------
export function addTask(h, b) {
  const title = clean(b.title, 200); if (!title) throw httpErr(400, 'Task title is required.');
  const cid = b.contact_id && HEX32.test(b.contact_id) && h.prepare('SELECT 1 FROM contacts WHERE id=?').get(b.contact_id) ? b.contact_id : null;
  const did = b.deal_id && HEX32.test(b.deal_id) && h.prepare('SELECT 1 FROM deals WHERE id=?').get(b.deal_id) ? b.deal_id : null;
  if ((b.contact_id && !cid) || (b.deal_id && !did)) throw httpErr(404, 'Not found.');
  const id = rid(); h.prepare('INSERT INTO tasks(id,contact_id,deal_id,title,description,due_at,priority,assigned_to,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, cid, did, title, optStr(b.description, 1000, true), dateIn(b.due_at), PRIORITIES.includes(b.priority) ? b.priority : 'medium', optStr(b.assigned_to, 60), now()); return id;
}
export function updateTask(h, t, b) {
  if (b.done !== undefined && typeof b.done !== 'boolean') throw httpErr(400, 'Done must be true or false.');
  const title = b.title === undefined ? t.title : clean(b.title, 200);
  if (!title) throw httpErr(400, 'Task title cannot be empty.');
  const due = b.due_at === undefined ? t.due_at : dateIn(b.due_at);
  const priority = b.priority ?? t.priority;
  if (!PRIORITIES.includes(priority)) throw httpErr(400, 'Unknown priority.');
  const assigned = b.assigned_to === undefined ? t.assigned_to : optStr(b.assigned_to, 60);
  const description = b.description === undefined ? t.description : optStr(b.description, 1000, true);
  const changed = b.done !== undefined && b.done !== (t.done_at !== null);
  const done = changed ? (b.done ? now() : null) : t.done_at;
  h.prepare('UPDATE tasks SET title=?,due_at=?,priority=?,assigned_to=?,description=?,done_at=? WHERE id=?')
    .run(title, due, priority, assigned, description, done, t.id);
  if (changed) log(h, b.done ? 'task-done' : 'task-reopened', t.id, title);
  return h.prepare('SELECT * FROM tasks WHERE id=?').get(t.id);
}
export const listTasks = (h, q) => {
  const w = [], a = []; if (q.get('open') === '1') w.push('t.done_at IS NULL'); if (q.get('assigned')) { w.push('t.assigned_to=?'); a.push(q.get('assigned')); }
  return listPage(h, q, 'tasks', `SELECT t.*,c.name contact_name,d.title deal_title FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id LEFT JOIN deals d ON d.id=t.deal_id${w.length ? ' WHERE ' + w.join(' AND ') : ''}`, '(t.done_at IS NOT NULL), t.due_at IS NULL, t.due_at, t.id', a);
};

// ---------- views and templates ----------
export function saveView(h, b) {
  const entity = ['leads', 'deals'].includes(b.entity) ? b.entity : null, name = clean(b.name, 60); if (!entity || !name) throw httpErr(400, 'A view needs a list and a name.');
  const spec = JSON.stringify({ filters: Object.fromEntries(Object.entries(b.filters || {}).slice(0, 12).map(([k, v]) => [clean(k, 20), clean(v, 80)])), sort: clean(b.sort, 20), dir: b.dir === 'asc' ? 'asc' : 'desc', mode: b.mode === 'kanban' ? 'kanban' : 'list' });
  const id = rid(); h.prepare('INSERT INTO views(id,entity,name,spec,pinned,created_at) VALUES(?,?,?,?,?,?)').run(id, entity, name, spec, b.pinned ? 1 : 0, now()); return id;
}
export const listViews = h => h.prepare('SELECT * FROM views ORDER BY pinned DESC, name').all().map(v => ({ ...v, spec: JSON.parse(v.spec) }));
export function saveTemplate(h, b, id) {
  const name = clean(b.name, 60), subject = clean(b.subject, 200), text = clean(b.body, 4000, true); if (!name || !subject || !text) throw httpErr(400, 'A template needs a name, a subject and text.');
  if (id) h.prepare('UPDATE templates SET name=?,subject=?,body=?,updated_at=? WHERE id=?').run(name, subject, text, now(), id);
  else { id = rid(); h.prepare('INSERT INTO templates(id,name,subject,body,updated_at) VALUES(?,?,?,?,?)').run(id, name, subject, text, now()); } return id;
}
export function renderTemplate(h, tpl, contactId, senderName) {
  const c = contactId && HEX32.test(contactId) ? h.prepare('SELECT * FROM contacts WHERE id=?').get(contactId) : null;
  const fill = s => s.replace(/\{\{\s*name\s*\}\}/g, c?.name || 'there').replace(/\{\{\s*first_name\s*\}\}/g, (c?.name || 'there').split(' ')[0]).replace(/\{\{\s*company\s*\}\}/g, c?.company || 'your company').replace(/\{\{\s*sender\s*\}\}/g, senderName || '');
  return { subject: fill(tpl.subject), body: fill(tpl.body), to: c?.email || '', marketing_consent: !!c?.consent_marketing,
    warning: c && !c.consent_marketing ? 'This person has not agreed to marketing email. Send only a direct reply to their enquiry.' : '' };
}

// ---------- import and export ----------
const COLMAP = { name: 'name', 'full name': 'name', email: 'email', 'e-mail': 'email', phone: 'phone', mobile: 'phone', company: 'company', organization: 'company', organisation: 'company', source: 'source', campaign: 'campaign', status: 'stage', value: 'value', 'assigned to': 'assigned_to', assigned_to: 'assigned_to', notes: 'message', note: 'message', message: 'message' };
export function importLeads(h, text) {
  const rows = parseCsv(text, 2001); if (rows.length < 2) throw httpErr(400, 'The file needs a header row and at least one lead.');
  const head = rows[0].map(x => COLMAP[x.trim().toLowerCase()] || null); if (!head.includes('name')) throw httpErr(400, 'The header row needs a "name" column.');
  const out = { created: 0, duplicates: 0, failed: 0, errors: [] };
  h.exec('BEGIN');
  try {
    rows.slice(1).forEach((r, i) => {
      const b = {}; head.forEach((k, j) => { if (k && r[j] !== undefined && r[j].trim() !== '') b[k] = r[j].trim(); });
      try {
        const st = b.stage; delete b.stage; const res = addLead(h, b, { source: 'import' });
        if (res.duplicate) out.duplicates++; else { out.created++; if (st && LEAD_STATUSES.includes(st.toLowerCase()) && st.toLowerCase() !== 'new' && st.toLowerCase() !== 'converted') h.prepare('UPDATE contacts SET stage=? WHERE id=?').run(st.toLowerCase(), res.id); }
      } catch (e) { out.failed++; if (out.errors.length < 30) out.errors.push(`Row ${i + 2}: ${e.message}`); }
    });
    log(h, 'import', null, `${out.created} created, ${out.duplicates} duplicates, ${out.failed} failed`); h.exec('COMMIT');
  } catch (e) { h.exec('ROLLBACK'); throw e; }
  return out;
}
export function exportCsv(h, entity) {
  const cols = entity === 'deals' ? ['title', 'stage', 'value', 'probability', 'contact_name', 'organization_name', 'source', 'campaign', 'assigned_to', 'created_at', 'closed_at', 'lost_reason']
    : ['name', 'email', 'phone', 'company', 'stage', 'source', 'campaign', 'medium', 'assigned_to', 'value', 'consent_marketing', 'sla_state', 'created_at'];
  const rows = entity === 'deals' ? h.prepare(DEAL_SELECT + ' ORDER BY d.created_at DESC').all() : h.prepare('SELECT * FROM contacts ORDER BY created_at DESC').all();
  const cell = (r, c) => (c.endsWith('_at') && r[c]) ? new Date(r[c]).toISOString() : r[c];
  return [cols.join(','), ...rows.map(r => cols.map(c => csvCell(cell(r, c))).join(','))].join('\n');
}

// ---------- attention, rules, dashboard, reports ----------
export function attention(h, at = now()) {
  const totals = {}, s = getSettings(h);
  function preview(key, fields, from, order, ...args) {
    totals[key] = h.prepare('SELECT COUNT(*) n FROM ' + from).get(...args).n;
    return h.prepare('SELECT ' + fields + ' FROM ' + from + ' ORDER BY ' + order + ',id LIMIT 20').all(...args);
  }
  return {
    overdue_tasks: preview('overdue_tasks', 'id,title,due_at,priority', 'tasks WHERE done_at IS NULL AND due_at IS NOT NULL AND due_at<?', 'due_at', at),
    sla_breached: preview('sla_breached', "id,name,sla_due_at", "contacts WHERE sla_state='breached' AND stage='new'", 'sla_due_at'),
    stale_leads: preview('stale_leads', "id,name,stage,last_touch_at", "contacts WHERE stage IN ('new','contacted','nurture') AND last_touch_at<? AND (SELECT COUNT(*) FROM deals d WHERE d.contact_id=contacts.id)=0", 'last_touch_at', at - s.stale_days * DAY),
    stuck_deals: preview('stuck_deals', "id,title,stage,last_touch_at", "deals WHERE stage NOT IN ('won','lost') AND last_touch_at<?", 'last_touch_at', at - 2 * s.stale_days * DAY),
    posts_in_review: preview('posts_in_review', "id,title", "posts WHERE status='review'", 'updated_at'),
    totals,
    posts_next_7_days: h.prepare("SELECT id,title,publish_at FROM posts WHERE status='scheduled' AND publish_at BETWEEN ? AND ? ORDER BY publish_at").all(at, at + 7 * DAY),
  };
}
/** Built-in follow-up rules. They only create tasks and flags for a human. Nothing is emailed to a lead from here. */
export function runRules(h, at = now()) {
  const s = getSettings(h), out = { sla_breached: 0, stale_tasks: 0, escalated: 0 };
  out.sla_breached = Number(h.prepare("UPDATE contacts SET sla_state='breached' WHERE sla_state='open' AND first_response_at IS NULL AND sla_due_at IS NOT NULL AND sla_due_at<?").run(at).changes);
  if (out.sla_breached) log(h, 'sla-breached', null, `${out.sla_breached} lead(s) waited longer than ${s.sla_hours} hours`);
  // a lead that has been answered, converted or moved on no longer owes a reply
  h.prepare("UPDATE tasks SET done_at=?,description='Closed: the lead was contacted' WHERE done_at IS NULL AND auto_key LIKE 'reply:%' AND contact_id IN (SELECT id FROM contacts WHERE first_response_at IS NOT NULL OR stage!='new')").run(at);
  h.prepare("UPDATE contacts SET first_response_at=COALESCE(first_response_at,updated_at),sla_state=CASE WHEN sla_state='open' THEN 'met' ELSE sla_state END WHERE stage!='new' AND first_response_at IS NULL").run();
  const week = Math.floor(at / (7 * DAY));
  for (const c of h.prepare("SELECT id,name,assigned_to FROM contacts WHERE stage IN ('new','contacted','nurture') AND last_touch_at<? AND (SELECT COUNT(*) FROM deals d WHERE d.contact_id=contacts.id)=0 LIMIT 100").all(at - s.stale_days * DAY))
    out.stale_tasks += Number(h.prepare('INSERT OR IGNORE INTO tasks(id,contact_id,title,due_at,priority,assigned_to,auto_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(rid(), c.id, `Follow up with ${c.name} (no contact for ${s.stale_days} days)`, at, 'medium', c.assigned_to, `stale:${c.id}:${week}`, at).changes);
  out.escalated = Number(h.prepare("UPDATE tasks SET priority='high' WHERE done_at IS NULL AND due_at IS NOT NULL AND due_at<? AND priority!='high'").run(at - 3 * DAY).changes);
  return out;
}
export function summary(h, at = now()) {
  const n = (sql, ...a) => h.prepare(sql).get(...a).n, [m0] = monthRange(thisMonth()), a = attention(h, at).totals;
  const open = h.prepare("SELECT COALESCE(SUM(value),0) v, COALESCE(SUM(value*probability/100.0),0) w FROM deals WHERE stage NOT IN ('won','lost')").get();
  const flags = a.overdue_tasks + a.sla_breached + a.stale_leads + a.stuck_deals;
  return {
    contacts: n('SELECT COUNT(*) n FROM contacts'), new_this_month: n('SELECT COUNT(*) n FROM contacts WHERE created_at>=?', m0),
    open_deals: n("SELECT COUNT(*) n FROM deals WHERE stage NOT IN ('won','lost')"), open_tasks: n('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL'), overdue_tasks: a.overdue_tasks,
    posts_published: n("SELECT COUNT(*) n FROM posts WHERE status='published'"), posts_in_review: a.posts_in_review, stale_leads: a.stale_leads, sla_breached: a.sla_breached,
    open_pipeline_value: open.v, weighted_pipeline_value: Math.round(open.w),
    health: flags > 3 ? 'needs attention' : (flags + a.posts_in_review ? 'watch' : 'on track'),
  };
}
export function dashboard(h, from, to) {
  const q = (sql, ...a) => h.prepare(sql).all(...a), n = (sql, ...a) => h.prepare(sql).get(...a).n, t = now();
  const created = n('SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<?', from, to);
  const responded = n('SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<? AND first_response_at IS NOT NULL', from, to);
  const qualified = n("SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<? AND stage IN ('qualified','converted')", from, to);
  const dealsMade = n('SELECT COUNT(*) n FROM deals WHERE created_at>=? AND created_at<?', from, to);
  const won = q("SELECT value,created_at,closed_at FROM deals WHERE stage='won' AND closed_at>=? AND closed_at<?", from, to), lost = n("SELECT COUNT(*) n FROM deals WHERE stage='lost' AND closed_at>=? AND closed_at<?", from, to);
  const pct = (a, b) => b ? Math.round(a / b * 100) : null;
  const sla = q("SELECT sla_state s,COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<? GROUP BY sla_state", from, to);
  const avgResp = h.prepare('SELECT AVG(first_response_at-created_at) a FROM contacts WHERE created_at>=? AND created_at<? AND first_response_at IS NOT NULL').get(from, to).a;
  return {
    range: { from, to }, leads: { created, by_status: q('SELECT stage,COUNT(*) n FROM contacts GROUP BY stage'), by_source: q(`SELECT c.source, COUNT(*) leads,
      (SELECT COUNT(*) FROM deals d JOIN contacts c2 ON c2.id=d.contact_id WHERE c2.source=c.source AND d.created_at>=? AND d.created_at<?) deals,
      (SELECT COUNT(*) FROM deals d JOIN contacts c2 ON c2.id=d.contact_id WHERE c2.source=c.source AND d.stage='won' AND d.closed_at>=? AND d.closed_at<?) won
      FROM contacts c WHERE c.created_at>=? AND c.created_at<? GROUP BY c.source ORDER BY leads DESC`, from, to, from, to, from, to),
      by_campaign: q("SELECT COALESCE(campaign,'(none)') campaign, COUNT(*) leads FROM contacts WHERE created_at>=? AND created_at<? GROUP BY campaign ORDER BY leads DESC LIMIT 20", from, to) },
    funnel: [{ step: 'Leads', n: created }, { step: 'Contacted', n: responded, pct: pct(responded, created) }, { step: 'Qualified', n: qualified, pct: pct(qualified, created) }, { step: 'Deals', n: dealsMade, pct: pct(dealsMade, created) }, { step: 'Won', n: won.length, pct: pct(won.length, created) }],
    pipeline: q("SELECT stage,COUNT(*) n,COALESCE(SUM(value),0) value,COALESCE(SUM(value*probability/100.0),0) weighted FROM deals WHERE stage NOT IN ('won','lost') GROUP BY stage"),
    deals: { won: won.length, won_value: won.reduce((a, d) => a + d.value, 0), lost, win_rate: pct(won.length, won.length + lost), avg_cycle_days: won.length ? Math.round(won.reduce((a, d) => a + (d.closed_at - d.created_at), 0) / won.length / DAY) : null },
    response: { avg_first_response_hours: avgResp == null ? null : Math.round(avgResp / 360000) / 10, by_state: sla },
    tasks: { open: n('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL'), overdue: n('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL AND due_at<?', t), done_in_range: n('SELECT COUNT(*) n FROM tasks WHERE done_at>=? AND done_at<?', from, to) },
    content: q('SELECT status,COUNT(*) n FROM posts GROUP BY status'),
  };
}
export function report(h, month, profileOf) {
  const [s, e] = monthRange(month), q = (sql, ...a) => h.prepare(sql).all(...a), n = (sql, ...a) => h.prepare(sql).get(...a).n;
  const [y, m] = month.split('-').map(Number), prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7), [ps, pe] = monthRange(prev);
  const d = dashboard(h, s, e), wonItems = q("SELECT d.id,d.title,d.value,o.name organization FROM deals d LEFT JOIN organizations o ON o.id=d.organization_id WHERE d.stage='won' AND d.closed_at>=? AND d.closed_at<?", s, e);
  const kpis = q('SELECT metric,value,target FROM kpis WHERE period=? ORDER BY metric', month).map(k => ({ ...k, attainment: k.target ? Math.round(k.value / k.target * 100) : null }));
  return {
    month, generated_at: now(), client: profileOf(h),
    leads: { new: d.leads.created, previous_month: n('SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<?', ps, pe), by_source: d.leads.by_source.map(x => ({ source: x.source, n: x.leads, deals: x.deals, won: x.won })), by_campaign: d.leads.by_campaign,
      pipeline_now: d.pipeline, funnel: d.funnel, won_in_month: { count: wonItems.length, value: wonItems.reduce((a, c) => a + c.value, 0), items: wonItems }, lost_in_month: d.deals.lost, win_rate: d.deals.win_rate, avg_cycle_days: d.deals.avg_cycle_days },
    response: d.response,
    work: { tasks_completed: d.tasks.done_in_range, tasks_open: d.tasks.open, tasks_overdue: d.tasks.overdue },
    content: { published: q("SELECT id,title,published_at FROM posts WHERE status='published' AND published_at>=? AND published_at<? ORDER BY published_at", s, e), in_pipeline: q("SELECT status,COUNT(*) n FROM posts WHERE status IN ('draft','review','scheduled') GROUP BY status") },
    kpis, attention: attention(h),
  };
}

// ---------- routes ----------
/** CRM routes under /api/owner/clients/:cid/. Returns true when it handled the request. */
export async function crmRoutes(c) {
  const { m, seg, url, h, body, ok, bad, rowOr404, same, res } = c;
  const created = id => json(res, 201, { id });
  if (same(seg, ['settings'])) { if (m === 'GET') return ok({ settings: getSettings(h) }), true; if (m === 'PATCH') { const s = saveSettings(h, await body()); c.audit('settings-changed'); return ok({ settings: s }), true; } }
  if (same(seg, ['dashboard']) && m === 'GET') {
    const to = url.searchParams.get('to') ? dateIn(url.searchParams.get('to')) : now() + 1000, from = url.searchParams.get('from') ? dateIn(url.searchParams.get('from')) : to - 30 * DAY;
    return ok(dashboard(h, from, to)), true;
  }
  if (same(seg, ['rules', 'run']) && m === 'POST') { const r = runRules(h); c.audit('rules-run'); return ok(r), true; }
  // leads and contacts
  if (same(seg, ['contacts'])) {
    if (m === 'GET') return ok(listLeads(h, url.searchParams)), true;
    if (m === 'POST') { const r = addLead(h, await body()); return json(res, r.duplicate ? 200 : 201, r), true; }
  }
  if (same(seg, ['contacts', 'import']) && m === 'POST') { const b = await body(c.req, 600000); const r = importLeads(h, String(b.csv || '')); c.audit('leads-imported', `${r.created} created`); return ok(r), true; }
  if (same(seg, ['contacts', 'export']) && m === 'GET') { c.audit('leads-exported'); return c.csv(exportCsv(h, 'leads'), 'leads.csv'), true; }
  if (seg[0] === 'contacts' && seg.length >= 2 && !['import', 'export'].includes(seg[1])) {
    const row = rowOr404('SELECT * FROM contacts WHERE id=?', seg[1]), sub = seg[2];
    if (seg.length === 2 && m === 'GET') return ok({ contact: leadFull(h, row.id) }), true;
    if (seg.length === 2 && m === 'PATCH') return ok({ contact: updateLead(h, row, await body()) }), true;
    if (seg.length === 2 && m === 'DELETE') { const tasks_detached = deleteLead(h, row, { keepTasks: true }); fire('leadErased', h, row); return ok({ deleted: true, tasks_detached }), true; }
    if (sub === 'interactions' && m === 'POST') { addInteraction(h, { contact_id: row.id }, await body()); return created(row.id), true; }
    if (sub === 'convert' && m === 'POST') { const b = await body(); return created(addDeal(h, { ...b, contact_id: row.id })), true; }
  }
  // organizations
  if (same(seg, ['orgs'])) {
    if (m === 'GET') return ok({ orgs: h.prepare('SELECT o.*,(SELECT COUNT(*) FROM contacts c WHERE c.organization_id=o.id) contacts,(SELECT COUNT(*) FROM deals d WHERE d.organization_id=o.id) deals FROM organizations o ORDER BY o.name LIMIT 500').all() }), true;
    if (m === 'POST') { const b = await body(); if (!clean(b.name, 120)) bad(400, 'Name is required.'); return created(upsertOrg(h, b.name, b)), true; }
  }
  if (seg[0] === 'orgs' && seg.length === 2) {
    const o = rowOr404('SELECT * FROM organizations WHERE id=?', seg[1]);
    if (m === 'GET') return ok({ org: o, contacts: h.prepare('SELECT id,name,email,stage FROM contacts WHERE organization_id=?').all(o.id), deals: h.prepare('SELECT id,title,stage,value FROM deals WHERE organization_id=?').all(o.id) }), true;
    if (m === 'PATCH') {
      const b = await body(), set = {}; if (b.name !== undefined) { set.name = clean(b.name, 120); if (!set.name) bad(400, 'Name cannot be empty.'); const x = h.prepare('SELECT id FROM organizations WHERE lower(name)=lower(?) AND id!=?').get(set.name, o.id); if (x) bad(409, 'Another organization has that name.'); }
      for (const [k, mx] of [['website', 160], ['industry', 80], ['size', 40], ['city', 80], ['notes', 1000]]) if (b[k] !== undefined) set[k] = optStr(b[k], mx, k === 'notes');
      const keys = Object.keys(set); if (keys.length) h.prepare(`UPDATE organizations SET ${keys.map(k => k + '=?').join(',')},updated_at=? WHERE id=?`).run(...keys.map(k => set[k]), now(), o.id);
      return ok({ org: h.prepare('SELECT * FROM organizations WHERE id=?').get(o.id) }), true;
    }
    if (m === 'DELETE') { h.prepare('UPDATE contacts SET organization_id=NULL WHERE organization_id=?').run(o.id); h.prepare('UPDATE deals SET organization_id=NULL WHERE organization_id=?').run(o.id); h.prepare('DELETE FROM organizations WHERE id=?').run(o.id); return ok({ deleted: true }), true; }
  }
  // deals
  if (same(seg, ['deals'])) { if (m === 'GET') return ok(listDeals(h, url.searchParams)), true; if (m === 'POST') return created(addDeal(h, await body())), true; }
  if (same(seg, ['deals', 'export']) && m === 'GET') { c.audit('deals-exported'); return c.csv(exportCsv(h, 'deals'), 'deals.csv'), true; }
  if (seg[0] === 'deals' && seg.length >= 2 && seg[1] !== 'export') {
    const d = rowOr404('SELECT * FROM deals WHERE id=?', seg[1]);
    if (seg.length === 2 && m === 'GET') return ok({ deal: dealFull(h, d.id) }), true;
    if (seg.length === 2 && m === 'PATCH') { updateDeal(h, d, await body()); return ok({ deal: dealFull(h, d.id) }), true; }
    if (seg.length === 2 && m === 'DELETE') { for (const t of ['interactions', 'tasks']) h.prepare(`DELETE FROM ${t} WHERE deal_id=?`).run(d.id); h.prepare('DELETE FROM deals WHERE id=?').run(d.id); log(h, 'deal-deleted', d.id, d.title); return ok({ deleted: true }), true; }
    if (seg[2] === 'interactions' && m === 'POST') { addInteraction(h, { deal_id: d.id }, await body()); return created(d.id), true; }
  }
  // tasks
  if (same(seg, ['tasks'])) { if (m === 'GET') return ok(listTasks(h, url.searchParams)), true; if (m === 'POST') return created(addTask(h, await body())), true; }
  if (seg[0] === 'tasks' && seg.length === 2) {
    const patch = m === 'PATCH' ? await body() : null;
    const t = rowOr404('SELECT * FROM tasks WHERE id=?', seg[1]);
    if (m === 'PATCH') return ok({ task: updateTask(h, t, patch) }), true;
    if (m === 'DELETE') { h.prepare('DELETE FROM tasks WHERE id=?').run(t.id); return ok({ deleted: true }), true; }
  }
  // views and templates
  if (same(seg, ['views'])) { if (m === 'GET') return ok({ views: listViews(h) }), true; if (m === 'POST') return created(saveView(h, await body())), true; }
  if (seg[0] === 'views' && seg.length === 2 && m === 'DELETE') { rowOr404('SELECT id FROM views WHERE id=?', seg[1]); h.prepare('DELETE FROM views WHERE id=?').run(seg[1]); return ok({ deleted: true }), true; }
  if (same(seg, ['templates'])) { if (m === 'GET') return ok({ templates: h.prepare('SELECT * FROM templates ORDER BY name').all() }), true; if (m === 'POST') return created(saveTemplate(h, await body())), true; }
  if (seg[0] === 'templates' && seg.length >= 2) {
    const t = rowOr404('SELECT * FROM templates WHERE id=?', seg[1]);
    if (seg.length === 2 && m === 'PATCH') { saveTemplate(h, { ...t, ...await body() }, t.id); return ok({ saved: true }), true; }
    if (seg.length === 2 && m === 'DELETE') { h.prepare('DELETE FROM templates WHERE id=?').run(t.id); return ok({ deleted: true }), true; }
    if (seg[2] === 'render' && m === 'GET') return ok(renderTemplate(h, t, url.searchParams.get('contact'), c.profile().contact_name)), true;
  }
  return false;
}
