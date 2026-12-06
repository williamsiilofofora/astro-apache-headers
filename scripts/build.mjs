// Cross-platform build (Windows cmd/PowerShell, macOS, Linux): no rm, no chmod in package.json.
// Cleans dist/, compiles with the project's TypeScript, marks the CLI executable where it matters.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const require = createRequire(import.meta.url);

rmSync(dist, { recursive: true, force: true });

let tsc;
try {
  tsc = require.resolve('typescript/bin/tsc');
} catch {
  console.error('build: TypeScript is not installed. Run "npm install" in the package folder first.');
  process.exit(1);
}
const r = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
if (!existsSync(cli)) {
  console.error('build: dist/cli.js is missing after compilation.');
  process.exit(1);
}
if (process.platform !== 'win32') chmodSync(cli, 0o755);
console.log('build: dist/ ready.');
