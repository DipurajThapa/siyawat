// Small helpers shared by the workspace modules (CRM, CMS, home sync).
import { now, rid, clean, httpErr } from './core.mjs';
export const DAY = 86400e3, DUBAI_MS = 4 * 3600e3;
export const HEX32 = /^[a-f0-9]{32}$/, SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const log = (h, kind, ref, detail = '') => h.prepare('INSERT INTO activity(id,kind,ref,detail,created_at) VALUES(?,?,?,?,?)').run(rid(), kind, ref || null, String(detail).slice(0, 300), now());
export const optStr = (v, max, multi) => v == null ? null : (clean(v, max, multi) || null);
export const intIn = (v, lo, hi, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
export const dateIn = v => { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); if (!Number.isFinite(t) || Math.abs(t - now()) > 3650 * DAY) throw httpErr(400, 'Invalid date.'); return t; };
export const slugify = (s, d = 'post') => String(s).toLowerCase().normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || d;
export const monthRange = m => { const [y, mo] = m.split('-').map(Number); return [Date.UTC(y, mo - 1, 1) - DUBAI_MS, Date.UTC(y, mo, 1) - DUBAI_MS]; };
export const thisMonth = () => new Date(now() + DUBAI_MS).toISOString().slice(0, 7);
export async function body(req, max = 120000) {
  const ct = String(req.headers['content-type'] || ''); if (!ct.includes('application/json')) throw httpErr(415, 'Send JSON.');
  const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > max) throw httpErr(413, 'Request too large.'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch { throw httpErr(400, 'Invalid JSON body.'); }
}
export async function rawBody(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max * 4) { req.destroy(); throw httpErr(413, 'File too large.'); } if (n <= max) chunks.push(c); } // oversized bodies are drained so the sender can read the 413
  if (n > max) throw httpErr(413, 'File too large.');
  return Buffer.concat(chunks);
}
/** CSV cell that cannot run as a spreadsheet formula. */
export const csvCell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
export function parseCsv(text, maxRows = 2000) {
  const rows = []; let row = [], cur = '', q = false; const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; if (rows.length > maxRows + 1) throw httpErr(413, `At most ${maxRows} rows per import.`); }
    else cur += ch;
  }
  row.push(cur); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

export function listPage(h, query, key, sql, order, args) {
  const limit = Math.min(500, Math.max(1, Number.parseInt(query.get('limit'), 10) || 500));
  const offset = Math.min(1e6, Math.max(0, Number.parseInt(query.get('offset'), 10) || 0));
  const total = h.prepare('SELECT COUNT(*) n FROM (' + sql + ')').get(...args).n;
  return { [key]: h.prepare(sql + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?').all(...args, limit, offset), total };
}
