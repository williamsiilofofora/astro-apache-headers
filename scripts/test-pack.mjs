
 // Pre-publication check, the way a user gets the package:
 //   1. npm pack (runs prepack -> build), or reuse an existing archive;
 //   2. for each Astro version, a fresh mini-site OUTSIDE this repository installs the .tgz;
 //   3. astro build must produce the CSP header with the right hash, and the CLI must work.
 //
 // Usage:
 //   npm run test:pack -- [--astro 5,6,7] [--keep]
 //   npm run test:pack -- --package ./package.tgz --astro 5
 //
 // Default: 5,6,7 — tests the latest resolved release
 // for each requested Astro major version.
 // Works on Windows (cmd/PowerShell), macOS and Linux.

 import { spawnSync } from 'node:child_process';
 import { createHash } from 'node:crypto';
 import {
   existsSync,
   mkdirSync,
   mkdtempSync,
   readFileSync,
   readdirSync,
   rmSync,
   writeFileSync
 } from 'node:fs';
 import { tmpdir } from 'node:os';
 import { basename, dirname, join, resolve } from 'node:path';
 import { fileURLToPath } from 'node:url';
 import { parseArgs } from 'node:util';

 const { values } = parseArgs({
   options: {
     astro: { type: 'string', default: '5,6,7' },
     keep: { type: 'boolean', default: false },
     package: { type: 'string' }
   }
 });

 const versions = values.astro
   .split(',')
   .map((v) => v.trim())
   .filter(Boolean);

 if (versions.length === 0) {
   console.error('✖ At least one Astro version must be specified.');
   process.exit(1);
 }

 const pkgDir = fileURLToPath(new URL('..', import.meta.url));
 const work = mkdtempSync(join(tmpdir(), 'aah-pack-'));
 const isWin = process.platform === 'win32';

 // No shell anywhere: on Windows a shell splits paths such as
 // "C:\Program Files\nodejs\node.exe".
 // npm is run as `node npm-cli.js`, which needs no shell on any platform.

 function findNpmCli() {
   const candidates = [
     process.env.npm_execpath,
     join(
       dirname(process.execPath),
       'node_modules',
       'npm',
       'bin',
       'npm-cli.js'
     ),
     join(
       dirname(process.execPath),
       '..',
       'lib',
       'node_modules',
       'npm',
       'bin',
       'npm-cli.js'
     )
   ];

   return candidates.find(
     (p) => p && /npm-cli\.c?js$/.test(p) && existsSync(p)
   );
 }

 const npmCli = findNpmCli();

 if (!npmCli) {
   console.error(
     '✖ npm-cli.js not found: run this script with "npm run test:pack".'
   );
   process.exit(1);
 }

 function run(cmd, args, cwd, env = {}) {
   const r = spawnSync(cmd, args, {
     cwd,
     encoding: 'utf8',
     shell: false,
     env: {
       ...process.env,
       ASTRO_TELEMETRY_DISABLED: '1',
       NO_COLOR: '1',
       ...env
     }
   });

   if (r.error) {
     return {
       status: 1,
       out: String(r.error)
     };
   }

   return {
     status: r.status,
     out: `${r.stdout ?? ''}${r.stderr ?? ''}`
   };
 }

 const npm = (args, cwd) =>
   run(process.execPath, [npmCli, ...args], cwd);

 function fail(msg, out) {
   console.error(`\n✖ ${msg}`);

   if (out) {
     console.error(out.split('\n').slice(-40).join('\n'));
   }

   console.error(`(work folder kept: ${work})`);
   process.exit(1);
 }

 // 1. Pack or reuse an existing npm archive

 let tgzPath;

 if (values.package !== undefined) {
   tgzPath = resolve(values.package);

   if (!existsSync(tgzPath) || !tgzPath.endsWith('.tgz')) {
     fail(`Invalid package archive: ${tgzPath}`);
   }

   console.log(`• Using existing package → ${tgzPath}`);
 } else {
   console.log(`• npm pack (prepack builds dist/) → ${work}`);

   const pack = npm(
     ['pack', '--pack-destination', work],
     pkgDir
   );

   if (pack.status !== 0) {
     fail('npm pack failed', pack.out);
   }

   const tgz = readdirSync(work).find(
     (f) => f.endsWith('.tgz')
   );

   if (!tgz) {
     fail('no .tgz produced', pack.out);
   }

   tgzPath = join(work, tgz);
 }

 const tgz = basename(tgzPath);

 // 2. Validate package archive contents

 const listing = run('tar', ['-tzf', tgzPath], work);

 if (listing.status !== 0) {
   fail('Unable to inspect package archive', listing.out);
 }

 const archiveFiles = listing.out.split(/\r?\n/);

 const requiredFiles = [
   'package/package.json',
   'package/dist/index.js',
   'package/dist/index.d.ts',
   'package/dist/cli.js',
   'package/README.md',
   'package/README.fr.md',
   'package/LICENSE',
   'package/CHANGELOG.md'
 ];

 for (const file of requiredFiles) {
   if (!archiveFiles.includes(file)) {
     fail(`${file} missing from ${tgz}`, listing.out);
   }
 }

 console.log(`  ✓ ${tgz}`);

 // 3. Test the installed package against each Astro version

 const INLINE = "console.log('astro-apache-headers pack test')";

 const expectedHash =
   `'sha256-${createHash('sha256')
     .update(INLINE)
     .digest('base64')}'`;

 const results = [];

 for (const version of versions) {
   const site = join(
     work,
     `site-astro-${version.replace(/[^\w.-]/g, '_')}`
   );

   mkdirSync(join(site, 'src/pages'), { recursive: true });
   mkdirSync(join(site, 'public'), { recursive: true });

   writeFileSync(
     join(site, 'package.json'),
     JSON.stringify(
       {
         name: 'aah-pack-site',
         private: true,
         type: 'module'
       },
       null,
       2
     )
   );

   writeFileSync(
     join(site, 'astro.config.mjs'),
     `import { defineConfig } from 'astro/config';
 import apacheHeaders from 'astro-apache-headers';

 export default defineConfig({
   site: 'https://example.com',
   integrations: [apacheHeaders()]
 });
 `
   );

   writeFileSync(
     join(site, 'public/.htaccess'),
     'ErrorDocument 404 /404.html\n'
   );

   writeFileSync(
     join(site, 'src/pages/index.astro'),
     `<html><head><title>t</title><script is:inline>${INLINE}</script></head><body><p>ok</p><script>document.querySelector('p').dataset.ok = '1';</script></body></html>
 `
   );

   writeFileSync(
     join(site, 'apache-headers.config.mjs'),
     "export default { frameOptions: 'SAMEORIGIN' };\n"
   );

   console.log(
     `• Astro ${version}: npm install astro@${version} + ${tgz}`
   );

   const inst = npm(
     [
       'install',
       '--no-audit',
       '--no-fund',
       `astro@${version}`,
       tgzPath
     ],
     site
   );

   if (inst.status !== 0) {
     fail(`npm install failed (Astro ${version})`, inst.out);
   }

   const astroPkg = JSON.parse(
     readFileSync(
       join(site, 'node_modules/astro/package.json'),
       'utf8'
     )
   );

   const astroVersion = astroPkg.version;

   const astroBin =
     typeof astroPkg.bin === 'string'
       ? astroPkg.bin
       : astroPkg.bin.astro;

   // Astro integration build

   const build = run(
     process.execPath,
     [
       join(site, 'node_modules/astro', astroBin),
       'build'
     ],
     site
   );

   if (build.status !== 0) {
     fail(
       `astro build failed (Astro ${astroVersion})`,
       build.out
     );
   }

   if (
     !/\[astro-apache-headers\] wrote \.htaccess \(appended\)/.test(
       build.out
     )
   ) {
     fail('integration did not run', build.out);
   }

   const ht = readFileSync(
     join(site, 'dist/.htaccess'),
     'utf8'
   );

   // Existing Apache rules must be preserved

   if (!ht.startsWith('ErrorDocument 404 /404.html')) {
     fail('public/.htaccess rules were not kept', ht);
   }

   // CSP must contain the expected inline script hash

   if (!ht.includes(expectedHash)) {
     fail(`hash ${expectedHash} missing from the CSP`, ht);
   }

   // Generated assets must receive immutable cache rules

   const assetsDir = join(site, 'dist/_astro');
   const assetsHtaccess = join(assetsDir, '.htaccess');

   if (existsSync(assetsDir)) {
     if (
       !existsSync(assetsHtaccess) ||
       !readFileSync(assetsHtaccess, 'utf8').includes('immutable')
     ) {
       fail('_astro/.htaccess missing or invalid');
     }
   }

   // CLI: verify the npm bin link and execute its target
   // directly with Node.js, without a shell.

   const shim = join(
     site,
     'node_modules',
     '.bin',
     isWin
       ? 'astro-apache-headers.cmd'
       : 'astro-apache-headers'
   );

   if (!existsSync(shim)) {
     fail(`bin link missing: ${shim}`);
   }

   const installed = JSON.parse(
     readFileSync(
       join(
         site,
         'node_modules/astro-apache-headers/package.json'
       ),
       'utf8'
     )
   );

   const cliPath = join(
     site,
     'node_modules/astro-apache-headers',
     installed.bin['astro-apache-headers']
   );

   const cli = run(
     process.execPath,
     [
       cliPath,
       'dist',
       '--site',
       'https://example.com'
     ],
     site
   );

   if (cli.status !== 0) {
     fail('CLI failed', cli.out);
   }

   if (
     !readFileSync(
       join(site, 'dist/.htaccess'),
       'utf8'
     ).includes('X-Frame-Options "SAMEORIGIN"')
   ) {
     fail('CLI did not apply its config file', cli.out);
   }

   // Invalid CLI arguments must be rejected

   const bad = run(
     process.execPath,
     [
       cliPath,
       'dist',
       '--assets',
       '.'
     ],
     site
   );

   if (
     bad.status === 0 ||
     !/assets-dir/.test(bad.out)
   ) {
     fail('CLI accepted --assets .', bad.out);
   }

   results.push(
     `  ✓ Astro ${astroVersion}: import + build + CSP hash + CLI`
   );

   console.log(results[results.length - 1]);
 }

 // 4. Report results

 console.log(
   `\nAll good with Node ${process.version}:\n` +
   `${results.join('\n')}\n` +
   `Package: ${tgzPath}`
 );

 // 5. Clean temporary test sites.
 // Preserve the npm archive and never delete an external archive.

 if (!values.keep) {
   for (const file of readdirSync(work)) {
     if (!file.endsWith('.tgz')) {
       rmSync(join(work, file), {
         recursive: true,
         force: true
       });
     }
   }

   if (readdirSync(work).length === 0) {
     rmSync(work, {
       recursive: true,
       force: true
     });
   }
 }
