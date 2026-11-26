// Copies non-TypeScript assets (icons, codex metadata) into dist. Works on Windows, macOS and Linux.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const targets = [
  { dir: 'nodes/Instagram', extensions: ['.svg', '.json'] },
  { dir: 'credentials', extensions: ['.svg'] },
];

for (const { dir, extensions } of targets) {
  const outDir = join('dist', dir);
  mkdirSync(outDir, { recursive: true });
  for (const file of readdirSync(dir)) {
    if (extensions.some((extension) => file.endsWith(extension))) {
      cpSync(join(dir, file), join(outDir, file));
    }
  }
}
