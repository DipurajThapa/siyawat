import { rmSync } from 'node:fs';

export function waitForServer(child, directory) {
  child.once('close', () => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  let errors = '';
  child.stderr.on('data', data => { errors = (errors + data).slice(-2000); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Server start timed out. ' + errors));
    }, 10000);
    child.on('error', reject);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('Server exited ' + code + ' ' + errors));
    });
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('Siyawat server on')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}
