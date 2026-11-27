// Compila o addon contra os headers do Electron instalado no monorepo.
// (É N-API, então funcionaria até com os headers do Node, mas assim fica alinhado.)

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronVersion = require('electron/package.json').version;
const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');

console.log(`[audio] compilando telao-audio para Electron ${electronVersion} (${process.arch})`);
const result = spawnSync(
  process.execPath,
  [nodeGyp, 'rebuild', `--target=${electronVersion}`, `--arch=${process.arch}`, '--dist-url=https://electronjs.org/headers'],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
