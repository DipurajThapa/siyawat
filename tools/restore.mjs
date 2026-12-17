// Restore a backup run into a data directory. The service MUST be stopped first.
// Usage: node tools/restore.mjs <backup-run-dir> <target-data-dir>      Env: BACKUP_PASSPHRASE (if the run is encrypted)
// Existing files in the target are moved to <target>/pre-restore-<timestamp>/ before anything is written, never deleted.
import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, renameSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { scryptSync, createDecipheriv } from 'node:crypto';

const [runDir, target] = [process.argv[2], process.argv[3]].map(p => p && resolve(p));
if (!runDir || !target) { console.error('Usage: node tools/restore.mjs <backup-run-dir> <target-data-dir>'); process.exit(1); }
const pass = process.env.BACKUP_PASSPHRASE || '';
const plain = f => {
  const b = readFileSync(f); if (!f.endsWith('.enc')) return b;
  if (!pass) throw new Error('This backup is encrypted. Set BACKUP_PASSPHRASE.');
  if (b.subarray(0, 4).toString() !== 'SWB1') throw new Error('Not a Siyawat backup file: ' + f);
  const d = createDecipheriv('aes-256-gcm', scryptSync(pass, b.subarray(4, 20), 32), b.subarray(20, 32)); d.setAuthTag(b.subarray(32, 48));
  return Buffer.concat([d.update(b.subarray(48)), d.final()]); // throws on a wrong passphrase or damaged file
};
const files = readdirSync(runDir).filter(f => /\.sqlite(\.enc)?$/.test(f));
if (!files.some(f => f.startsWith('main.sqlite'))) { console.error('No main.sqlite in', runDir); process.exit(1); }
const staged = new Map();
let expected = [];
const scratch = mkdtempSync(join(tmpdir(), 'swrestore-'));
try {
  for (const f of files) { // decrypt and verify everything before touching the target
    const buf = plain(join(runDir, f)); const tmp = join(scratch, 'v.sqlite'); writeFileSync(tmp, buf, { mode: 0o600 });
    const c = new DatabaseSync(tmp); let r;
    try {
      r = c.prepare('PRAGMA integrity_check').get().integrity_check;
      if (/^main\.sqlite(?:\.enc)?$/.test(f) && c.prepare("SELECT 1 FROM sqlite_master WHERE name='workspaces' AND type='table'").get())
        expected = c.prepare('SELECT id FROM workspaces').all().map(row => row.id);
    } finally { c.close(); rmSync(tmp, { force: true }); }
    if (r !== 'ok') throw new Error('integrity_check failed for ' + f); staged.set(f.replace(/\.enc$/, ''), buf);
  }
  for (const id of expected) {
    if (!/^[a-f0-9]{32}$/.test(id) || !staged.has('client-' + id + '.sqlite')) throw new Error('Backup is missing a registered workspace: ' + id);
  }
} finally { rmSync(scratch, { recursive: true, force: true }); }
mkdirSync(join(target, 'clients'), { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-'), park = join(target, 'pre-restore-' + stamp); mkdirSync(park + '/clients', { recursive: true });
const moveAway = (p, to) => { for (const s of ['', '-wal', '-shm']) if (existsSync(p + s)) renameSync(p + s, to + s); };
moveAway(join(target, 'siyawat.sqlite'), join(park, 'siyawat.sqlite'));
for (const [name, buf] of staged) {
  if (name === 'main.sqlite') { writeFileSync(join(target, 'siyawat.sqlite'), buf, { mode: 0o600 }); continue; }
  const id = name.replace(/^client-/, ''); const dest = join(target, 'clients', id); moveAway(dest, join(park, 'clients', id)); writeFileSync(dest, buf, { mode: 0o600 });
}
console.log(`Restored ${staged.size} databases into ${target}. Previous files are in ${park}. Start the service and check /readyz.`);
