import { readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = new URL('../', import.meta.url).pathname;

async function collectJsFiles(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name.endsWith('-runtime')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectJsFiles(full, out);
    } else if (['.mjs', '.js'].includes(extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const files = await collectJsFiles(root);
let checked = 0;
for (const file of files) {
  await execFileAsync(process.execPath, ['--check', file]);
  checked++;
}
console.log(`Syntax check passed for ${checked} JS/MJS files.`);
