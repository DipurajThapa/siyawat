// Consistent online backup of the SQLite database. Usage: node tools/backup.mjs [target-file]
import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';
const src = resolve(process.env.DATABASE_PATH || join(import.meta.dirname, '..', 'server', 'data', 'siyawat.sqlite'));
const out = resolve(process.argv[2] || `${src}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
const db = new DatabaseSync(src); db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`); db.close();
console.log('Backup written to', out);
