import { resolve } from 'node:path';
import { restore } from './backup.mjs';

if (process.argv.length !== 4) throw Error('Usage: npm run restore -- SNAPSHOT NEW_DIRECTORY');
console.log('Restored main database and', await restore(resolve(process.argv[2]), resolve(process.argv[3])), 'workspaces.');
