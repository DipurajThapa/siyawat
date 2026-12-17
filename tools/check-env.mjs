// Preflight for production settings. Usage: set -a; . /etc/siyawat.env; set +a; node tools/check-env.mjs
import { productionProblems } from '../server/prodcheck.mjs';
const bad = productionProblems(process.env);
if (process.env.NODE_ENV !== 'production') bad.unshift('NODE_ENV must be production.');
if (!process.env.BACKUP_PASSPHRASE || process.env.BACKUP_PASSPHRASE.length < 16) bad.push('BACKUP_PASSPHRASE (16+ characters) is needed for encrypted backups.');
if (!process.env.MAILING_ADDRESS) bad.push('MAILING_ADDRESS is empty (needed before any newsletter).');
if (bad.length) { console.error('NOT READY:\n - ' + bad.join('\n - ')); process.exit(1); }
console.log('Environment looks ready for production.'); process.exit(0);
