// Pre-publication check, the way a user gets the package:
//   1. npm pack (runs prepack → build) into a temporary folder;
//   2. for each Astro version, a fresh mini-site OUTSIDE this repository installs the .tgz;
//   3. astro build must produce the CSP header with the right hash, and the CLI must work.
//
// Usage: npm run test:pack -- [--astro 5.0.9,6,7] [--keep]
// Default: 5,6,7 — npm picks, for each major, the newest version that supports the running Node.
// Works on Windows (cmd/PowerShell), macOS and Linux.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { astro: { type: 'string', default: '5,6,7' }, keep: { type: 'boolean', default: false } } });
const versions = values.astro.split(',').map((v) => v.trim()).filter(Boolean);
const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'aah-pack-'));
const isWin = process.platform === 'win32';

// No shell anywhere: on Windows a shell splits paths such as "C:\Program Files\nodejs\node.exe".
// npm is run as `node npm-cli.js`, which needs no shell on any platform.
function findNpmCli() {
  const candidates = [
    process.env.npm_execpath, // set by `npm run`
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Windows layout
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Unix layout
  ];
  return candidates.find((p) => p && /npm-cli\.c?js$/.test(p) && existsSync(p));
}
const npmCli = findNpmCli();
if (!npmCli) {
  console.error('✖ npm-cli.js not found: run this script with "npm run test:pack".');
  process.exit(1);
}

function run(cmd, args, cwd, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: false, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', NO_COLOR: '1', ...env } });
  if (r.error) return { status: 1, out: String(r.error) };
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const npm = (args, cwd) => run(process.execPath, [npmCli, ...args], cwd);
function fail(msg, out) {
  console.error(`\n✖ ${msg}`);
  if (out) console.error(out.split('\n').slice(-40).join('\n'));
  console.error(`(work folder kept: ${work})`);
  process.exit(1);
}

// 1. Pack
console.log(`• npm pack (prepack builds dist/) → ${work}`);
const pack = npm(['pack', '--pack-destination', work], pkgDir);
if (pack.status !== 0) fail('npm pack failed', pack.out);
const tgz = readdirSync(work).find((f) => f.endsWith('.tgz'));
if (!tgz) fail('no .tgz produced', pack.out);
const tgzPath = join(work, tgz);
const listing = run('tar', ['-tzf', tgzPath], work);
for (const f of ['package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/cli.js', 'package/README.md', 'package/README.fr.md', 'package/LICENSE']) {
  if (listing.status === 0 && !listing.out.includes(f)) fail(`${f} missing from ${tgz}`, listing.out);
}
console.log(`  ✓ ${tgz}`);

const INLINE = "console.log('astro-apache-headers pack test')";
const expectedHash = `'sha256-${createHash('sha256').update(INLINE).digest('base64')}'`;
const results = [];

for (const version of versions) {
  const site = join(work, `site-astro-${version.replace(/[^\w.-]/g, '_')}`);
  mkdirSync(join(site, 'src/pages'), { recursive: true });
  mkdirSync(join(site, 'public'), { recursive: true });
  writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'aah-pack-site', private: true, type: 'module' }, null, 2));
  writeFileSync(join(site, 'astro.config.mjs'), `import { defineConfig } from 'astro/config';
import apacheHeaders from 'astro-apache-headers';
export default defineConfig({ site: 'https://example.com', integrations: [apacheHeaders()] });
`);
  writeFileSync(join(site, 'public/.htaccess'), 'ErrorDocument 404 /404.html\n');
  writeFileSync(join(site, 'src/pages/index.astro'), `<html><head><title>t</title><script is:inline>${INLINE}</script></head><body><p>ok</p><script>document.querySelector('p').dataset.ok = '1';</script></body></html>
`);
  writeFileSync(join(site, 'apache-headers.config.mjs'), "export default { frameOptions: 'SAMEORIGIN' };\n");

  console.log(`• Astro ${version}: npm install astro@${version} + ${tgz}`);
  const inst = npm(['install', '--no-audit', '--no-fund', `astro@${version}`, tgzPath], site);
  if (inst.status !== 0) fail(`npm install failed (Astro ${version})`, inst.out);
  const astroPkg = JSON.parse(readFileSync(join(site, 'node_modules/astro/package.json'), 'utf8'));
  const astroVersion = astroPkg.version;
  const astroBin = typeof astroPkg.bin === 'string' ? astroPkg.bin : astroPkg.bin.astro;

  const build = run(process.execPath, [join(site, 'node_modules/astro', astroBin), 'build'], site);
  if (build.status !== 0) fail(`astro build failed (Astro ${astroVersion})`, build.out);
  if (!/\[astro-apache-headers\] wrote \.htaccess \(appended\)/.test(build.out)) fail('integration did not run', build.out);
  const ht = readFileSync(join(site, 'dist/.htaccess'), 'utf8');
  if (!ht.startsWith('ErrorDocument 404 /404.html')) fail('public/.htaccess rules were not kept', ht);
  if (!ht.includes(expectedHash)) fail(`hash ${expectedHash} missing from the CSP`, ht);
  if (existsSync(join(site, 'dist/_astro')) && !readFileSync(join(site, 'dist/_astro/.htaccess'), 'utf8').includes('immutable')) fail('_astro/.htaccess missing');

  // CLI: the bin link npm created, and the file it points to, run with node (no shell, works with spaces).
  const shim = join(site, 'node_modules', '.bin', isWin ? 'astro-apache-headers.cmd' : 'astro-apache-headers');
  if (!existsSync(shim)) fail(`bin link missing: ${shim}`);
  const installed = JSON.parse(readFileSync(join(site, 'node_modules/astro-apache-headers/package.json'), 'utf8'));
  const cliPath = join(site, 'node_modules/astro-apache-headers', installed.bin['astro-apache-headers']);
  const cli = run(process.execPath, [cliPath, 'dist', '--site', 'https://example.com'], site);
  if (cli.status !== 0) fail('CLI failed', cli.out);
  if (!readFileSync(join(site, 'dist/.htaccess'), 'utf8').includes('X-Frame-Options "SAMEORIGIN"')) fail('CLI did not apply its config file', cli.out);
  const bad = run(process.execPath, [cliPath, 'dist', '--assets', '.'], site);
  if (bad.status === 0 || !/assets-dir/.test(bad.out)) fail('CLI accepted --assets .', bad.out);

  results.push(`  ✓ Astro ${astroVersion}: import + build + CSP hash + CLI`);
  console.log(results[results.length - 1]);
}

console.log(`\nAll good with Node ${process.version}:\n${results.join('\n')}\nPackage: ${tgzPath}`);
if (!values.keep) {
  for (const f of readdirSync(work)) if (!f.endsWith('.tgz')) rmSync(join(work, f), { recursive: true, force: true });
}
