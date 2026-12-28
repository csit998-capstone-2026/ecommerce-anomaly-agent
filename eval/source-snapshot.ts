import { createHash } from 'node:crypto';
import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Include the whole backend and evaluation source tree so a newly extracted
// helper cannot silently change the experiment while keeping the old digest.
export async function sourceSnapshot() {
  const paths = await Array.fromAsync(glob(['src/**/*.ts', 'eval/**/*.ts'], { cwd: root }));
  const sourceFiles = paths.map(file => file.split(path.sep).join('/')).sort();
  const hash = createHash('sha256');
  for (const file of sourceFiles) {
    hash.update(file);
    hash.update(await readFile(path.join(root, file)));
  }
  return { sourceSha256: hash.digest('hex'), sourceFiles };
}
