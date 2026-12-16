import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';

function key() {
  if (!/^[a-f0-9]{64}$/i.test(process.env.BACKUP_KEY || '')) throw Error('Provide a dedicated 32-byte hex BACKUP_KEY.');
  return Buffer.from(process.env.BACKUP_KEY, 'hex');
}

function inspect(file, id) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('SQLite integrity check failed');
    if (id) {
      if (db.prepare("SELECT v FROM profile WHERE k='tenant_id'").get()?.v !== id) throw Error('Workspace identity mismatch');
    } else {
      const ids = db.prepare('SELECT id FROM workspaces ORDER BY id').all().map(row => row.id);
      if (!ids.every(i => /^[a-f0-9]{32}$/.test(i))) throw Error('Invalid workspace registry');
      return ids;
    }
  } finally { db.close(); }
}

// Publish only complete sets. The authenticated main snapshot determines the client list.
export async function snapshot(source, target) {
  const secret = key();
  if (existsSync(target)) throw Error('Backup destination exists');
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(target + '.partial-');
  const scratch = mkdtempSync(join(tmpdir(), 'siyawat-snapshot-'));
  const batch = randomBytes(16);
  async function save(file, id) {
    const name = id || 'main';
    const temp = join(scratch, name);
    const db = new DatabaseSync(file, { readOnly: true });
    try { db.exec("PRAGMA busy_timeout=5000; VACUUM INTO '" + temp.replaceAll("'", "''") + "'"); }
    finally { db.close(); }
    const ids = inspect(temp, id);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(Buffer.concat([batch, Buffer.from(name)]));
    const out = join(staging, name + '.enc');
    await pipeline(createReadStream(temp), cipher, createWriteStream(out, { flags: 'wx', mode: 0o600 }));
    writeFileSync(out + '.meta', Buffer.concat([iv, cipher.getAuthTag()]), { mode: 0o600 });
    rmSync(temp);
    return ids;
  }
  try {
    const ids = await save(source);
    for (const id of ids) await save(join(dirname(source), 'clients', id + '.sqlite'), id);
    writeFileSync(join(staging, 'batch'), batch, { mode: 0o600 });
    renameSync(staging, target);
    return ids.length;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export async function restore(source, target) {
  const secret = key();
  if (existsSync(target)) throw Error('Restore requires a new directory');
  const batch = readFileSync(join(source, 'batch'));
  if (batch.length !== 16) throw Error('Invalid backup identifier');
  const staging = mkdtempSync(target + '.partial-');
  async function load(id) {
    const name = id || 'main';
    const file = join(source, name + '.enc');
    const out = id ? join(staging, 'clients', id + '.sqlite') : join(staging, 'siyawat.sqlite');
    const meta = readFileSync(file + '.meta');
    if (meta.length !== 28 || !statSync(file).size) throw Error('Incomplete backup');
    const cipher = createDecipheriv('aes-256-gcm', secret, meta.subarray(0, 12));
    cipher.setAAD(Buffer.concat([batch, Buffer.from(name)]));
    cipher.setAuthTag(meta.subarray(12));
    await pipeline(createReadStream(file), cipher, createWriteStream(out, { flags: 'wx', mode: 0o600 }));
    return inspect(out, id);
  }
  try {
    mkdirSync(join(staging, 'clients'), { mode: 0o700 });
    const ids = await load();
    for (const id of ids) await load(id);
    renameSync(staging, target);
    return ids.length;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  const src = resolve(process.env.DATABASE_PATH || join(import.meta.dirname, '../server/data/siyawat.sqlite'));
  const target = resolve(process.argv[2] || join(process.env.BACKUP_DIR || dirname(src), 'snapshot-' + new Date().toISOString().replace(/[:.]/g, '-')));
  console.log('Encrypted main database and', await snapshot(src, target), 'workspaces into', target);
}
