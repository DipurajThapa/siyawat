// Consistent online backup of the main database AND every client database.
// Usage: node tools/backup.mjs [backup-root]        (default: <data dir>/backups)
// Env:   DATABASE_PATH, BACKUP_PASSPHRASE (encrypts each file with AES-256-GCM, strongly advised), BACKUP_KEEP (default 14)
// Each run writes backup-root/<UTC timestamp>/ with one file per database, checks each copy with integrity_check,
// and removes older runs beyond BACKUP_KEEP. Copy the folder off the server afterwards (see DEPLOY.md).
import { DatabaseSync } from 'node:sqlite';
import { resolve, join, dirname } from 'node:path';
import { mkdirSync, readdirSync, existsSync, readFileSync, writeFileSync, rmSync, chmodSync, unlinkSync } from 'node:fs';
import { randomBytes, scryptSync, createCipheriv } from 'node:crypto';

const main = resolve(process.env.DATABASE_PATH || join(import.meta.dirname, '..', 'server', 'data', 'siyawat.sqlite'));
const root = resolve(process.argv[2] || join(dirname(main), 'backups'));
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
const pass = process.env.BACKUP_PASSPHRASE || '';
if (!existsSync(main)) { console.error('Main database not found:', main); process.exit(1); }
if (!pass) console.warn('WARNING: BACKUP_PASSPHRASE is not set. Backups will be written unencrypted.');
else if (pass.length < 16) { console.error('BACKUP_PASSPHRASE must be at least 16 characters.'); process.exit(1); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = join(root, stamp); mkdirSync(dir, { recursive: true, mode: 0o700 });
const q = p => p.replace(/'/g, "''");

function encrypt(file) { // file layout: "SWB1" | salt16 | iv12 | tag16 | ciphertext
  const salt = randomBytes(16), iv = randomBytes(12), key = scryptSync(pass, salt, 32);
  const c = createCipheriv('aes-256-gcm', key, iv); const enc = Buffer.concat([c.update(readFileSync(file)), c.final()]);
  writeFileSync(file + '.enc', Buffer.concat([Buffer.from('SWB1'), salt, iv, c.getAuthTag(), enc]), { mode: 0o600 }); unlinkSync(file);
}
function vacuum(srcFile, dest) {
  const source = new DatabaseSync(srcFile, { readOnly: true });
  try { source.exec(`VACUUM INTO '${q(dest)}'`); } finally { source.close(); }
}
function finish(name) {
  const out = join(dir, name);
  const c = new DatabaseSync(out); const r = c.prepare('PRAGMA integrity_check').get().integrity_check; c.close();
  if (r !== 'ok') throw new Error(`integrity_check failed for ${name}: ${r}`);
  chmodSync(out, 0o600); if (pass) encrypt(out);
  return name + (pass ? '.enc' : '');
}

const clients = join(dirname(main), 'clients');
const done = [];
try {
  // Read the registry from the copied main database so the backup uses that snapshot's client list.
  const registryCopy = join(dir, 'main.sqlite');
  vacuum(main, registryCopy);
  const registry = new DatabaseSync(registryCopy, { readOnly: true });
  let registered;
  try {
    registered = registry.prepare("SELECT 1 FROM sqlite_master WHERE name='workspaces' AND type='table'").get()
      ? registry.prepare('SELECT id FROM workspaces ORDER BY id').all().map(row => row.id)
      : existsSync(clients) ? readdirSync(clients).filter(name => /^[a-f0-9]{32}\.sqlite$/.test(name)).map(name => name.slice(0, -7)) : [];
  } finally { registry.close(); }
  done.push(finish('main.sqlite'));
  for (const id of registered) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid workspace id in backup registry.');
    const file = join(clients, id + '.sqlite');
    if (!existsSync(file)) throw new Error('Registered workspace database is missing: ' + id);
    const name = 'client-' + id + '.sqlite';
    vacuum(file, join(dir, name));
    done.push(finish(name));
  }
} catch (err) {
  rmSync(dir, { recursive: true, force: true });
  throw err;
}
writeFileSync(join(dir, 'MANIFEST.txt'), `Siyawat backup ${stamp}\nencrypted: ${pass ? 'yes (AES-256-GCM, scrypt)' : 'NO'}\n${done.join('\n')}\n`, { mode: 0o600 });

const runs = readdirSync(root).filter(d => /^\d{4}-\d\d-\d\dT/.test(d)).sort();
for (const old of runs.slice(0, Math.max(0, runs.length - keep))) rmSync(join(root, old), { recursive: true, force: true });
console.log(`Backup written to ${dir} (${done.length} databases, ${pass ? 'encrypted' : 'NOT encrypted'}, keeping ${keep} runs)`);
