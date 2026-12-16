// Appointment booking: availability rules, double-booking guard, calendar files, reminders, cancel and reschedule.
import { db, env, BIZ, OWNER_TO, CONFIG, rid, now, tx, queue, leadEvent, hmac, safeEq, clean } from './core.mjs';
import { createLead, svcName, scoreLead } from './leads.mjs';

const DEFAULTS = { days: [1, 2, 3, 4, 5], startMin: 10 * 60, endMin: 17 * 60 + 30, slotMin: 30, noticeHours: 12, horizonDays: 21, maxPerDay: 6 };
export const BOOKING = { ...DEFAULTS, ...JSON.parse(env.BOOKING_CONFIG || '{}') };
const { days, startMin, endMin, slotMin, noticeHours, horizonDays, maxPerDay } = BOOKING;
if (!Array.isArray(days) || !days.length || !days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)
    || ![startMin, endMin, slotMin, horizonDays, maxPerDay].every(Number.isInteger)
    || startMin < 0 || endMin > 1440 || slotMin < 1 || startMin + slotMin > endMin
    || !Number.isFinite(noticeHours) || noticeHours < 0 || horizonDays < 1 || horizonDays > 400
    || noticeHours >= horizonDays * 24 || maxPerDay < 1) throw Error('Invalid BOOKING_CONFIG scheduling limits.');
export const CHANNELS = { phone: 'Phone call', video: 'Video call', whatsapp: 'WhatsApp call' };
const MIN = 60000, HOUR = 3600000, DAY = 86400000, OFF = BIZ.tzOffsetMin * MIN;

// ----- Dubai time helpers (UTC+4, no daylight saving) -----
export const dubaiParts = utc => { const d = new Date(utc + OFF); return { date: d.toISOString().slice(0, 10), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; };
export const dubaiMidnightUtc = date => Date.parse(date + 'T00:00:00Z') - OFF;
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
export function fmt(utc, tz = BIZ.tz) {
  let z = tz; try { new Intl.DateTimeFormat('en', { timeZone: z }); } catch { z = BIZ.tz; }
  return new Intl.DateTimeFormat('en-GB', { timeZone: z, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).format(new Date(utc));
}
const both = (utc, tz) => (tz && tz !== BIZ.tz ? `${fmt(utc, tz)} (${fmt(utc)} in Dubai)` : fmt(utc));

// ----- availability -----
function takenSet() { return new Set(db.prepare("SELECT start_utc FROM bookings WHERE status='confirmed'").all().map(r => r.start_utc)); }
function perDayCounts() { const m = {}; for (const r of db.prepare("SELECT start_utc FROM bookings WHERE status='confirmed'").all()) { const k = dubaiParts(r.start_utc).date; m[k] = (m[k] || 0) + 1; } return m; }
// Fixed-date UAE public holidays (New Year, National Day). Moving Islamic holidays are added through the blackouts table.
const FIXED_HOLIDAYS = new Set(['01-01', '12-02', '12-03']);
function blackoutSet() { const s = new Set(db.prepare('SELECT day FROM blackouts').all().map(r => r.day)); return new Proxy(s, { get(t, k) { if (k === 'has') return d => t.has(d) || FIXED_HOLIDAYS.has(String(d).slice(5)); const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } }); }

/** Is this start time a bookable slot at time `at`? Returns '' when yes, or the reason. */
export function slotProblem(startUtc, at = now(), ignoreId = null) {
  if (!Number.isInteger(startUtc) || startUtc % MIN || Math.abs(startUtc - at) > 400 * DAY) return 'That time is not valid.';
  const p = dubaiParts(startUtc);
  if (!BOOKING.days.includes(p.dow)) return 'We do not take calls on that day.';
  if (p.min < BOOKING.startMin || p.min + BOOKING.slotMin > BOOKING.endMin || (p.min - BOOKING.startMin) % BOOKING.slotMin) return 'That time is outside our call hours.';
  if (startUtc < at + BOOKING.noticeHours * HOUR) return `We need at least ${BOOKING.noticeHours} hours notice.`;
  if (startUtc > at + BOOKING.horizonDays * DAY) return 'That date is too far ahead.';
  if (blackoutSet().has(p.date)) return 'We are unavailable on that date.';
  const clash = db.prepare("SELECT id FROM bookings WHERE start_utc=? AND status='confirmed'").get(startUtc);
  if (clash && clash.id !== ignoreId) return 'That time was just taken.';
  const cnt = db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='confirmed' AND start_utc>=? AND start_utc<? AND id IS NOT ?").get(dubaiMidnightUtc(p.date), dubaiMidnightUtc(p.date) + DAY, ignoreId).n;
  if (cnt >= BOOKING.maxPerDay) return 'That day is fully booked.';
  return '';
}

export function listSlots(at = now(), fromDate = null, days = 14) {
  const start = fromDate && validDate(fromDate) ? dubaiMidnightUtc(fromDate) : dubaiMidnightUtc(dubaiParts(at).date);
  const n = Math.min(Math.max(Number(days) || 14, 1), 31), out = [];
  const taken = takenSet(), black = blackoutSet(), counts = perDayCounts();
  for (let i = 0; i < n; i++) {
    const dayStart = start + i * DAY, p = dubaiParts(dayStart + 12 * HOUR); // noon avoids edge cases
    if (!BOOKING.days.includes(p.dow) || black.has(p.date) || (counts[p.date] || 0) >= BOOKING.maxPerDay) continue;
    const slots = [];
    for (let m = BOOKING.startMin; m + BOOKING.slotMin <= BOOKING.endMin; m += BOOKING.slotMin) {
      const s = dayStart + m * MIN;
      if (s >= at + BOOKING.noticeHours * HOUR && s <= at + BOOKING.horizonDays * DAY && !taken.has(s)) slots.push(new Date(s).toISOString());
    }
    if (slots.length) out.push({ date: p.date, slots });
  }
  return { timezone: BIZ.tz, slotMinutes: BOOKING.slotMin, days: out };
}

// ----- tokens and calendar file -----
export const manageToken = id => hmac(`${id}:manage`);
export const manageUrl = id => `${CONFIG.baseUrl}/api/booking/manage?id=${id}&token=${encodeURIComponent(manageToken(id))}`;
export const tokenOk = (id, t) => typeof t === 'string' && safeEq(manageToken(id), t);
const icsEsc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
const icsParam = s => `"${String(s).replace(/[\u0000-\u001f\u007f"]/g, ' ').replace(/\\/g, '')}"`; // quoted parameter value: no control characters, no quotes
const icsDate = ms => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const fold = line => { const out = []; let b = Buffer.from(line); while (b.length > 74) { let cut = 74; while ((b[cut] & 0xc0) === 0x80) cut--; out.push(b.subarray(0, cut).toString()); b = Buffer.concat([Buffer.from(' '), b.subarray(cut)]); } out.push(b.toString()); return out.join('\r\n'); };
export function buildIcs(b, { method = 'REQUEST', sequence = b.seq || 0 } = {}) {
  const where = b.channel === 'video' ? (env.MEETING_URL || 'Video link to follow by email') : b.channel === 'whatsapp' ? 'WhatsApp call' : `Phone call to ${b.phone}`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Siyawat Consultancy//Booking//EN', 'CALSCALE:GREGORIAN', `METHOD:${method}`, 'BEGIN:VEVENT', `UID:${b.id}@siyawat-consultancy`, `SEQUENCE:${sequence}`, `DTSTAMP:${icsDate(now())}`,
    `DTSTART:${icsDate(b.start_utc)}`, `DTEND:${icsDate(b.end_utc)}`, `SUMMARY:${icsEsc(`${BIZ.brand}: call with ${b.name}`)}`, `DESCRIPTION:${icsEsc(`${CHANNELS[b.channel]}. Topic: ${svcName(b.service)}. Manage: ${manageUrl(b.id)}`)}`, `LOCATION:${icsEsc(where)}`,
    `ORGANIZER;CN=${icsParam(BIZ.brand)}:mailto:${BIZ.email}`, `ATTENDEE;CN=${icsParam(b.name)};RSVP=FALSE:mailto:${b.email.replace(/[\u0000-\u0020<>]/g, '')}`, `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, 'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'DESCRIPTION:Call in 30 minutes', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
  return lines.map(fold).join('\r\n') + '\r\n';
}
const attach = (b, method, seq) => ({ name: 'siyawat-call.ics', type: `text/calendar; charset=utf-8; method=${method}`, content: buildIcs(b, { method, sequence: seq }) });

// ----- emails -----
const whereText = b => b.channel === 'phone' ? `We will call you on ${b.phone}.` : b.channel === 'video' ? (env.MEETING_URL ? `Join here: ${env.MEETING_URL}` : 'We will email you the video link before the call.') : 'We will call you on WhatsApp.';
function queueBookingMails(b, kind, at = now(), seq = b.seq || 0) {
  const when = both(b.start_utc, b.client_tz), dub = fmt(b.start_utc);
  const sub = { new: 'Your call is booked', moved: 'Your call has moved', cancelled: 'Your call is cancelled' }[kind];
  const method = kind === 'cancelled' ? 'CANCEL' : 'REQUEST';
  const lead = { new: 'Your call is confirmed.', moved: 'Your call has been moved to a new time.', cancelled: 'Your call has been cancelled.' }[kind];
  const tail = kind === 'cancelled' ? `You can book another time whenever you like: ${CONFIG.baseUrl}/book/` : `${whereText(b)}\n\nChange or cancel: ${manageUrl(b.id)}`;
  queue(null, b.email, 'booking-' + kind, `${sub}: ${fmt(b.start_utc, b.client_tz || BIZ.tz).split(',').slice(0, 2).join(',')}`, `Hello ${b.name},\n\n${lead}\n\nWhen: ${when}\nHow: ${CHANNELS[b.channel]}\nTopic: ${svcName(b.service)}\nLength: ${BOOKING.slotMin} minutes\n\n${tail}\n\n${BIZ.name}\n${BIZ.email} | ${BIZ.phone}`, 0, { refId: b.id, attach: attach(b, method, seq), dedupe: `bk:${b.id}:${kind}:${seq}:c` });
  const osub = { new: 'New call booked', moved: 'Call moved', cancelled: 'Call cancelled' }[kind], olead = { new: 'A new call has been booked.', moved: 'A call has been moved.', cancelled: 'A call has been cancelled.' }[kind];
  queue(null, OWNER_TO, 'booking-owner', `${osub}: ${b.name}, ${dub.split(',').slice(0, 2).join(',')}`, `${olead}\n\nWho: ${b.name} <${b.email}> ${b.phone || ''} ${b.company || ''}\nWhen (Dubai): ${dub}\nHow: ${CHANNELS[b.channel]}\nTopic: ${svcName(b.service)}\nNote: ${b.note || ''}\n\nManage: ${manageUrl(b.id)}`, 0, { refId: b.id, attach: attach(b, method, seq), dedupe: `bk:${b.id}:${kind}:${seq}:o` });
  if (kind === 'cancelled') return;
  const rem = (label, ms, who) => { const sendAt = b.start_utc - ms; if (sendAt > at + MIN) { // skip reminders that would already be late
    if (who === 'c') queue(null, b.email, 'booking-reminder', `Reminder: your call with ${BIZ.brand} is ${label}`, `Hello ${b.name},\n\nA reminder that your call is ${label}.\n\nWhen: ${when}\n${whereText(b)}\n\nChange or cancel: ${manageUrl(b.id)}\n\n${BIZ.name}`, 0, { sendAt, refId: b.id, dedupe: `bk:${b.id}:${seq}:r${ms}c` });
    else queue(null, OWNER_TO, 'booking-reminder', `Call ${label}: ${b.name}`, `${b.name} <${b.email}> ${b.phone || ''}\n${CHANNELS[b.channel]}. ${dub}\nTopic: ${svcName(b.service)}\nNote: ${b.note || ''}`, 0, { sendAt, refId: b.id, dedupe: `bk:${b.id}:${seq}:r${ms}o` }); } };
  rem('in 24 hours', 24 * HOUR, 'c'); rem('in 1 hour', HOUR, 'c'); rem('in 1 hour', HOUR, 'o');
}

// ----- create, cancel, reschedule -----
export function bookingView(b) { return { id: b.id, name: b.name, channel: b.channel, channelLabel: CHANNELS[b.channel], service: b.service, start: new Date(b.start_utc).toISOString(), end: new Date(b.end_utc).toISOString(), status: b.status, dubai: fmt(b.start_utc), local: fmt(b.start_utc, b.client_tz || BIZ.tz) }; }

export function createBooking(i, at = now()) {
  return tx(() => {
    const problem = slotProblem(i.startUtc, at);
    if (problem) { const e = new Error(problem); e.status = 409; e.slotTaken = true; throw e; }
    const lead = createLead({ name: i.name, email: i.email, phone: i.phone, company: i.company, service: i.service, region: i.region || 'Other', message: i.note || `Booked a ${CHANNELS[i.channel].toLowerCase()} for ${fmt(i.startUtc)}.`, source: 'booking', page: 'book', booked: true, utm_source: i.utm_source, utm_medium: i.utm_medium, utm_campaign: i.utm_campaign, timeline: 'asap' });
    const id = rid(), t = now();
    db.prepare("INSERT INTO bookings(id,lead_id,name,email,phone,company,channel,service,note,start_utc,end_utc,client_tz,status,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'confirmed',?,?,?)")
      .run(id, lead.id, i.name, i.email, i.phone || '', i.company || '', i.channel, i.service, i.note || '', i.startUtc, i.startUtc + BOOKING.slotMin * MIN, i.clientTz || '', i.source || 'book', t, t);
    const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
    leadEvent(lead.id, 'booked', fmt(b.start_utc)); queueBookingMails(b, 'new', at);
    return b;
  });
}

export function cancelBooking(id, reason = 'visitor', at = now()) {
  return tx(() => {
    const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
    if (!b) return null; if (b.status !== 'confirmed') return b;
    if (b.start_utc <= at && reason === 'visitor') { const e = new Error('This call has already started, so it can no longer be cancelled online.'); e.status = 409; throw e; }
    db.prepare("UPDATE bookings SET status='cancelled',cancelled_at=?,cancel_reason=?,seq=seq+1,updated_at=? WHERE id=?").run(now(), reason, now(), id);
    db.prepare("UPDATE outbox SET status='suppressed',last_error='booking cancelled',updated_at=? WHERE ref_id=? AND status='queued' AND type='booking-reminder'").run(now(), id);
    if (b.lead_id) leadEvent(b.lead_id, 'booking_cancelled', reason);
    const nb = db.prepare('SELECT * FROM bookings WHERE id=?').get(id); queueBookingMails(nb, 'cancelled', at, nb.seq); return nb;
  });
}

export function rescheduleBooking(id, startUtc, at = now()) {
  return tx(() => {
    const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
    if (!b || b.status !== 'confirmed') { const e = new Error('This booking can no longer be changed.'); e.status = 409; throw e; }
    if (b.start_utc <= at) { const e = new Error('This call has already started, so it can no longer be changed online.'); e.status = 409; throw e; }
    if (startUtc === b.start_utc) { const e = new Error('That is the time you already have. Choose a different time.'); e.status = 409; throw e; }
    const problem = slotProblem(startUtc, at, id);
    if (problem) { const e = new Error(problem); e.status = 409; e.slotTaken = true; throw e; }
    db.prepare('UPDATE bookings SET start_utc=?,end_utc=?,seq=seq+1,updated_at=? WHERE id=?').run(startUtc, startUtc + BOOKING.slotMin * MIN, now(), id);
    db.prepare("UPDATE outbox SET status='suppressed',last_error='booking moved',updated_at=? WHERE ref_id=? AND status='queued' AND type='booking-reminder'").run(now(), id);
    const nb = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
    if (b.lead_id) leadEvent(b.lead_id, 'booking_moved', fmt(startUtc)); queueBookingMails(nb, 'moved', at, nb.seq); return nb;
  });
}

/** Clock driven: mark finished calls completed. */
export function completeFinished(at = now()) {
  return Number(db.prepare("UPDATE bookings SET status='completed',updated_at=? WHERE status='confirmed' AND end_utc<=?").run(now(), at).changes);
}
