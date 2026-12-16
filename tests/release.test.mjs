import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

test('public build, production startup and mail readiness', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'Siyawat release '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const site = join(dir, 'dist'), policies = join(dir, 'policies.json');
  const origin = 'https://siyawat.example';
  const env = { ...process.env, NODE_ENV: 'production', BASE_URL: origin, SITE_DIR: site,
    HOST: '127.0.0.1', PORT: '14973', POLICY_FILE: policies, POLICIES_APPROVED: '1',
    ADMIN_SECRET: randomBytes(32).toString('hex'), TOKEN_SECRET: randomBytes(32).toString('hex'),
    EMAIL_MODE: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_SECURE: '1', SMTP_USER: 'test', SMTP_PASS: 'test',
    MAIL_FROM: 'test@example.com', OWNER_EMAIL: 'owner@example.com', MAILING_ADDRESS: 'Test only',
    ENQUIRY_TO: '', MEETING_URL: '', LEAD_WEBHOOK_URL: '', EMAIL_API_URL: '', WORKER: '1', TEST_MODE: '0',
    WHATSAPP_ENABLED: '0', DATABASE_PATH: join(dir, 'data', 'test.sqlite') };
  const build = (...args) => spawnSync('python3', ['src/build.py', '--out', site, ...args], { env, encoding: 'utf8' });
  assert.equal(build('--export-policies', policies).status, 0);
  const draft = build('--index');
  assert.match(draft.stderr, /Unresolved draft/);
  const fixture = JSON.parse(readFileSync(policies));
  for (const key of Object.keys(fixture)) fixture[key] = [['Example heading', 'Synthetic content for a local build test.']];
  writeFileSync(policies, JSON.stringify(fixture));
  const result = build('--index');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const read = file => readFileSync(join(site, file), 'utf8');
  const sitemap = read('sitemap.xml');
  assert.match(read('robots.txt'), /Allow: \//);
  assert.doesNotMatch(sitemap, /book\/confirmed|thank-you|\/guide\/|\/legal\//);
  assert.doesNotMatch(read('404.html'), /rel="canonical"/);
  for (const file of readdirSync(site, { recursive: true }).filter(f => f.endsWith('index.html'))) {
    const html = read(file);
    const url = origin + '/' + file.replaceAll('\\', '/').slice(0, -10);
    assert.ok(html.includes('rel="canonical" href="' + url + '"'), file);
    assert.equal(sitemap.includes('<loc>' + url + '</loc>'), !html.includes('content="noindex'), file);
    assert.doesNotMatch(html, /Not approved for publication|pending legal review/);
  }
  const reject = extra => spawnSync(process.execPath, ['server/server.mjs'], { env: { ...env, ...extra }, timeout: 4000, encoding: 'utf8' }).stderr;
  assert.match(reject({ EMAIL_MODE: 'off' }), /SMTP or Resend/);
  assert.match(reject({ BASE_URL: 'https://different.example' }), /matching BASE_URL/);
  assert.match(reject({ DATABASE_PATH: join(site, 'data.sqlite') }), /outside SITE_DIR/);
  assert.match(reject({ TEST_MODE: '1' }), /disable TEST_MODE/);
  const child = spawn(process.execPath, ['server/server.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  try {
    await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const url = 'http://127.0.0.1:' + env.PORT;
    const get = path => fetch(url + path);
    assert.equal((await get('/')).status, 200);
    assert.deepEqual((await (await get('/api/slots')).json()).channels.map(c => c.key), ['phone']);
    const db = new DatabaseSync(env.DATABASE_PATH);
    try {
      // Keep the scheduler entirely local, including the daily digest.
      db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES ('digest:last',?)").run(new Date(Date.now()+14400000).toISOString().slice(0,10));
      for (let i=0; i<40 && !(await get('/readyz')).ok; i++) await delay(100);
      assert.equal((await get('/readyz')).status, 200);
      db.prepare("INSERT INTO outbox(id,email,type,subject,body,send_after,created_at) VALUES('late','test@example.com','test','example','example',0,0)").run();
      assert.equal((await get('/readyz')).status, 503);
      assert.equal((await get('/healthz')).status, 200);
    } finally { db.close(); }
  } finally { child.kill(); await closed; }
});
