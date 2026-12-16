import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { snapshot, restore } from '../tools/backup.mjs';

test('near booking skips late reminder and survives recovery with its linked lead', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-reminder-'));

  Object.assign(process.env, {
    DATABASE_PATH: join(dir, 'main.sqlite'), NODE_ENV: 'test', EMAIL_MODE: 'off',
    TOKEN_SECRET: randomBytes(32).toString('hex'), BACKUP_KEY: randomBytes(32).toString('hex'),
    BOOKING_CONFIG: '', LEAD_WEBHOOK_URL: ''
  });
  const { db } = await import('../server/core.mjs');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  await import('../server/workspace.mjs');
  const { createBooking } = await import('../server/booking.mjs');
  // Monday at 10:00 Dubai time, booked with 15 hours of notice.
  const startUtc = Date.parse('2026-12-21T06:00:00Z');
  const booking = createBooking({ startUtc, name: 'Example Client', email: 'example@example.com',
    phone: '+971500000000', channel: 'phone', company: '', service: 'websites' }, startUtc - 15 * 3600000);
  const reminders = db.prepare("SELECT send_after FROM outbox WHERE type='booking-reminder'").all();
  assert.deepEqual(reminders.map(r => r.send_after), [startUtc - 3600000, startUtc - 3600000]);
  await snapshot(process.env.DATABASE_PATH, join(dir, 'backup'));
  await restore(join(dir, 'backup'), join(dir, 'restored'));
  const copy = new DatabaseSync(join(dir, 'restored/siyawat.sqlite'), { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT leads.id FROM leads JOIN bookings ON bookings.lead_id=leads.id WHERE bookings.id=?').get(booking.id).id, booking.lead_id);
  } finally { copy.close(); }
});
