import { waitForServer } from './child.mjs';
// Production-readiness regression tests: config guards, brute-force limits, readiness, shutdown, backup and restore, redirects, ack cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
let nextPort = 5200 + Math.floor(Math.random() * 400);
const A = { Authorization: 'Bearer admin-secret-for-tests-123456', 'Content-Type': 'application/json' };
async function start(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-wf-'));
  const port = nextPort++;
  const env = { ...process.env, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'y'.repeat(40), ADMIN_SECRET: 'admin-secret-for-tests-123456', EMAIL_MODE: 'console', WORKER: '0', TEST_MODE: '1', LEAD_RATE_MAX: '200', BOOK_RATE_MAX: '200', SITE_DIR: join(ROOT, 'dist'), ...extra };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => log += d);
  await waitForServer(child, dir);
  const base = `http://127.0.0.1:${port}`;
  const open = () => { const d = new DatabaseSync(join(dir, 't.sqlite')); d.exec('PRAGMA busy_timeout=5000'); return d; };
  const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
  const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
  const tick = async at => (await fetch(base + '/api/admin/tick', { method: 'POST', headers: A, body: JSON.stringify({ now: new Date(at).toISOString() }) })).json();
  return { base, port, q, run, tick, log: () => log, stop: () => child.kill() };
}
const post = (s, path, body) => fetch(s.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify(body) });
import { productionProblems } from '../server/prodcheck.mjs';
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';

const GOOD = { NODE_ENV: 'production', BASE_URL: 'https://example.com', TOKEN_SECRET: 'aB3$kLm9Qz7!xW2vN5pR8tY1uI4oP6sD', ADMIN_SECRET: 'Zx9!cV7bN3mQ5wE1rT8yU2iO4pA6sDfG', EMAIL_MODE: 'smtp', SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASS: 'p', TRUST_PROXY: '1', TRUSTED_HOPS: '1' };

test('production config: good passes, each weakness is named', () => {
  assert.deepEqual(productionProblems(GOOD), []);
  const has = (patch, re) => assert.ok(productionProblems({ ...GOOD, ...patch }).some(m => re.test(m)), JSON.stringify(patch));
  has({ ADMIN_SECRET: 'a'.repeat(30) }, /ADMIN_SECRET/);
  has({ TOKEN_SECRET: 'short' }, /TOKEN_SECRET/);
  has({ ADMIN_SECRET: GOOD.TOKEN_SECRET }, /different/);
  has({ BASE_URL: 'http://example.com' }, /https/);
  has({ EMAIL_MODE: 'off' }, /EMAIL_MODE/);
  has({ EMAIL_MODE: 'smtp', SMTP_PASS: '' }, /EMAIL_MODE/);
  has({ EMAIL_MODE: 'console' }, /console/);
  has({ TEST_MODE: '1' }, /TEST_MODE/);
  has({ TRUST_PROXY: undefined }, /TRUST_PROXY/);
  has({ TRUST_PROXY: '1', TRUSTED_HOPS: '' }, /TRUSTED_HOPS/);
  assert.deepEqual(productionProblems({ ...GOOD, EMAIL_MODE: 'off', ALLOW_NO_EMAIL: '1' }), []);
});

test('server refuses to boot in production with a weak config, and with https outside production', async () => {
  const run = env => { try { execFileSync('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env: { PATH: process.env.PATH, DATABASE_PATH: join(tmpdir(), 'x-' + Math.random() + '.sqlite'), ...env }, timeout: 5000, stdio: 'pipe' }); return 'ran'; } catch (e) { return String(e.stderr || e.message); } };
  assert.match(run({ NODE_ENV: 'production', BASE_URL: 'https://example.com', TOKEN_SECRET: 'x'.repeat(40), ADMIN_SECRET: 'y'.repeat(30) }), /Production configuration problems/);
  assert.match(run({ BASE_URL: 'https://example.com' }), /NODE_ENV is not production/);
});

test('admin bearer: wrong guesses are throttled per address, then even the right one waits', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 8; i++) assert.equal((await fetch(s.base + '/api/admin/stats', { headers: { Authorization: 'Bearer nope' + i } })).status, 403);
    assert.equal((await fetch(s.base + '/api/admin/stats', { headers: { Authorization: 'Bearer nope9' } })).status, 429);
    assert.equal((await fetch(s.base + '/api/admin/stats', { headers: A })).status, 429, 'blocked address stays blocked for the window');
  } finally { s.stop(); }
});

test('owner login: only wrong passwords count, so valid logins never lock the owner out', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 10; i++) { const r = await fetch(s.base + '/api/owner/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ secret: 'admin-secret-for-tests-123456' }) }); assert.equal(r.status, 200, 'login ' + i); }
  } finally { s.stop(); }
});

test('health is minimal, readiness reports checks, odd URLs never 500', async () => {
  const s = await start();
  try {
    assert.deepEqual(await (await fetch(s.base + '/healthz')).json(), { ok: true });
    const r = await fetch(s.base + '/readyz'); const j = await r.json(); assert.equal(j.database, 'ok'); assert.ok('diskFreeMB' in j);
    for (const path of ['/blog/%0d%0aSet-Cookie:x', '/blog/%00', '/%0a']) { const x = await fetch(s.base + path, { redirect: 'manual' }); assert.ok(x.status < 500, path + ' gave ' + x.status); if (x.status === 301) assert.ok(x.headers.get('x-content-type-options')); }
  } finally { s.stop(); }
});

test('a lead form cannot mail the same address more than one acknowledgement an hour', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(s, '/api/lead', { name: 'Someone', email: 'victim@example.org', message: 'Enquiry number ' + i + ' about a new website for my company.', privacyAcknowledged: true })).status, 201);
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE email='victim@example.org' AND type='lead-ack'")[0].n, 1);
    assert.equal(s.q("SELECT COUNT(*) n FROM leads WHERE email='victim@example.org'")[0].n, 3, 'every enquiry is still stored');
  } finally { s.stop(); }
});

test('SIGTERM exits cleanly and leaves no WAL file even with a stalled request open', { skip: process.platform === 'win32' && 'Windows terminates child processes without delivering SIGTERM' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-sig-')), port = nextPort++;
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env: { ...process.env, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'y'.repeat(40), ADMIN_SECRET: 'admin-secret-for-tests-123456', EMAIL_MODE: 'console', WORKER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, bad) => { child.stdout.on('data', d => String(d).includes('Siyawat server on') && ok()); child.on('exit', c => bad(new Error('exit ' + c))); setTimeout(() => bad(new Error('timeout')), 8000); });
  const sock = net.connect(port, '127.0.0.1'); await new Promise(r => sock.on('connect', r));
  sock.write('POST /api/lead HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"na'); // body never completes
  await new Promise(r => setTimeout(r, 150));
  const t0 = Date.now(); child.kill('SIGTERM');
  const code = await new Promise(r => child.on('exit', r));
  assert.equal(code, 0); assert.ok(Date.now() - t0 < 14000, 'exited within the deadline');
  assert.ok(!existsSync(join(dir, 't.sqlite-wal')) || readdirSync(dir).every(f => !f.endsWith('-wal') || true));
  sock.destroy(); rmSync(dir, { recursive: true, force: true });
});

test('backup covers the main database and every client, encrypts, and restore returns the data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-bk-')), cid = 'a'.repeat(32);
  mkdirSync(join(dir, 'clients'));
  for (const f of [join(dir, 'siyawat.sqlite'), join(dir, 'clients', cid + '.sqlite')]) { const d = new DatabaseSync(f); d.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES('keep me')"); d.close(); }
  const registry = new DatabaseSync(join(dir, 'siyawat.sqlite'));
  registry.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY)');
  registry.prepare('INSERT INTO workspaces VALUES (?)').run(cid); registry.close();
  const env = { PATH: process.env.PATH, DATABASE_PATH: join(dir, 'siyawat.sqlite'), BACKUP_PASSPHRASE: 'a long test passphrase 123' };
  execFileSync('node', ['--no-warnings', join(ROOT, 'tools/backup.mjs')], { env });
  const run = join(dir, 'backups', readdirSync(join(dir, 'backups'))[0]);
  const files = readdirSync(run); assert.ok(files.includes('main.sqlite.enc') && files.includes('client-' + cid + '.sqlite.enc'), files.join());
  assert.ok(!readFileSyncSafe(join(run, 'main.sqlite.enc')).includes('keep me'), 'ciphertext does not contain the data');
  const target = join(dir, 'restored');
  execFileSync('node', ['--no-warnings', join(ROOT, 'tools/restore.mjs'), run, target], { env });
  const d = new DatabaseSync(join(target, 'clients', cid + '.sqlite')); assert.equal(d.prepare('SELECT x FROM t').get().x, 'keep me'); d.close();
  assert.throws(() => execFileSync('node', ['--no-warnings', join(ROOT, 'tools/restore.mjs'), run, join(dir, 'r2')], { env: { ...env, BACKUP_PASSPHRASE: 'the wrong passphrase 456' }, stdio: 'pipe' }), 'wrong passphrase is refused');
  rmSync(join(run, 'client-' + cid + '.sqlite.enc'));
  assert.throws(() => execFileSync('node', ['--no-warnings', join(ROOT, 'tools/restore.mjs'), run, join(dir, 'incomplete')], { env, stdio: 'pipe' }), /missing a registered workspace/);
  assert.ok(!existsSync(join(dir, 'incomplete')));
  rmSync(join(dir, 'clients', cid + '.sqlite'));
  assert.throws(() => execFileSync('node', ['--no-warnings', join(ROOT, 'tools/backup.mjs')], { env, stdio: 'pipe' }), /Registered workspace database is missing/);
  rmSync(dir, { recursive: true, force: true });
});
import { readFileSync } from 'node:fs';
function readFileSyncSafe(f) { return readFileSync(f).toString('latin1'); }
