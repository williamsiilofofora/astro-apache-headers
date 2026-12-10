
// Cross-platform build (Windows, macOS, Linux).
// Cleans dist/, compiles TypeScript and marks the CLI executable.

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

const npmCli = process.env.npm_execpath;

if (!npmCli || !existsSync(npmCli)) {
  console.error('build: Run this script through npm run build.');
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });

const result = spawnSync(
  process.execPath,
  [npmCli, 'run', 'build:compile'],
  {
    cwd: root,
    stdio: 'inherit'
  }
);

if (result.error) {
  console.error('build: Compilation failed.', result.error.message);
  process.exit(1);
}

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

if (!existsSync(cli)) {
  console.error('build: dist/cli.js is missing after compilation.');
  process.exit(1);
}

if (process.platform !== 'win32') {
  chmodSync(cli, 0o755);
}

console.log('build: dist/ ready.');
