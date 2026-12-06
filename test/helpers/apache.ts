/**
 * Starts a throw-away Apache 2.4 serving a folder with `AllowOverride All`,
 * configured like typical shared hosting (mod_headers, mod_expires, mod_rewrite, mod_deflate…).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// An explicit APACHE_BIN / APACHE_MODULES is used alone (no silent fallback to another install).
const CANDIDATE_BINARIES = process.env.APACHE_BIN ? [process.env.APACHE_BIN] : ['/usr/sbin/apache2', '/usr/sbin/httpd', '/usr/local/apache2/bin/httpd'];
const CANDIDATE_MODULE_DIRS = process.env.APACHE_MODULES ? [process.env.APACHE_MODULES] : ['/usr/lib/apache2/modules', '/usr/lib64/httpd/modules', '/usr/local/apache2/modules'];

export const apacheBin = CANDIDATE_BINARIES.find((p): p is string => !!p && existsSync(p));
const moduleDir = CANDIDATE_MODULE_DIRS.find((p): p is string => !!p && existsSync(p));
export const apacheAvailable = !!apacheBin && !!moduleDir;

const MODULES = [
  ['mpm_event_module', 'mod_mpm_event.so'],
  ['authz_core_module', 'mod_authz_core.so'],
  ['dir_module', 'mod_dir.so'],
  ['mime_module', 'mod_mime.so'],
  ['headers_module', 'mod_headers.so'],
  ['expires_module', 'mod_expires.so'],
  ['rewrite_module', 'mod_rewrite.so'],
  ['filter_module', 'mod_filter.so'],
  ['deflate_module', 'mod_deflate.so'],
  ['log_config_module', 'mod_log_config.so'],
] as const;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (a && typeof a === 'object' ? resolve(a.port) : reject(new Error('no port'))));
    });
  });
}

export interface ApacheServer {
  url: string;
  errorLog(): string;
  stop(): Promise<void>;
}

export async function startApache(docroot: string, opts: { serverConfig?: string } = {}): Promise<ApacheServer> {
  if (!apacheBin || !moduleDir) throw new Error('Apache not available');
  const root = mkdtempSync(join(tmpdir(), 'aah-httpd-'));
  const port = await freePort();
  const isWin = process.platform === 'win32';
  // Apache wants forward slashes, also on Windows (Laragon, XAMPP…).
  const fwd = (p: string) => p.replace(/\\/g, '/');
  const mimeCandidates = ['/etc/mime.types', join(moduleDir, '..', 'conf', 'mime.types')];
  const mimeTypes = mimeCandidates.find((p) => existsSync(p));
  const loads = MODULES
    .filter(([, file]) => existsSync(join(moduleDir, file)))
    .map(([name, file]) => `LoadModule ${name} "${fwd(join(moduleDir, file))}"`);
  const conf = `
ServerRoot "${fwd(root)}"
Listen 127.0.0.1:${port}
${loads.join('\n')}
PidFile "${fwd(root)}/httpd.pid"
ErrorLog "${fwd(root)}/error.log"
LogLevel warn
${isWin ? '' : `Mutex file:${root} default`}
${mimeTypes ? `TypesConfig "${fwd(mimeTypes)}"` : 'AddType text/html .html\nAddType text/css .css\nAddType image/svg+xml .svg'}
AddType text/javascript .js .mjs
ServerName localhost
DocumentRoot "${fwd(docroot)}"
<Directory "${fwd(docroot)}">
  AllowOverride All
  Require all granted
</Directory>
${opts.serverConfig ?? ''}
`;
  const confPath = join(root, 'httpd.conf');
  writeFileSync(confPath, conf);
  const syntax = spawnSync(apacheBin, ['-t', '-f', confPath], { encoding: 'utf8' });
  if (syntax.status !== 0) throw new Error(`httpd config error: ${syntax.stderr}`);

  const child: ChildProcess = spawn(apacheBin, ['-f', confPath, '-DFOREGROUND'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { await fetch(url, { method: 'HEAD' }); break; } catch {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error('Apache did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return {
    url,
    errorLog: () => (existsSync(join(root, 'error.log')) ? readFileSync(join(root, 'error.log'), 'utf8') : ''),
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
    }),
  };
}
