import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import { BEGIN_MARKER, END_MARKER } from '../../src/htaccess.js';

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'aah-'));
  for (const [name, content] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe('generateApacheHeaders', () => {
  it('writes both .htaccess files and reports the policy', async () => {
    const dir = site({ 'index.html': page('<script>a()</script>'), 'blog/post/index.html': page('<script>b()</script>'), '_astro/x.abc.js': '' });
    const r = await generateApacheHeaders({ outDir: dir, site: 'https://example.com' });
    expect(r.pages).toBe(2);
    expect(r.scriptHashes).toHaveLength(2);
    expect(r.htaccess.mode).toBe('created');
    const ht = readFileSync(join(dir, '.htaccess'), 'utf8');
    expect(ht).toContain(`Header always set Content-Security-Policy "${r.policy}"`);
    expect(readFileSync(join(dir, '_astro/.htaccess'), 'utf8')).toContain('immutable');
  });

  it('is idempotent across rebuilds of the same folder', async () => {
    const dir = site({ 'index.html': page('<script>a()</script>'), '.htaccess': 'Options -Indexes\n' });
    await generateApacheHeaders({ outDir: dir });
    const first = readFileSync(join(dir, '.htaccess'), 'utf8');
    const r = await generateApacheHeaders({ outDir: dir });
    expect(r.htaccess.mode).toBe('replaced');
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe(first);
  });

  it('keeps the user rules around the markers', async () => {
    const dir = site({ 'index.html': page(''), '.htaccess': `# top\n${BEGIN_MARKER}\n${END_MARKER}\n# bottom\n` });
    await generateApacheHeaders({ outDir: dir });
    const ht = readFileSync(join(dir, '.htaccess'), 'utf8');
    expect(ht.startsWith('# top\n# BEGIN')).toBe(true);
    expect(ht.endsWith(`${END_MARKER}\n# bottom\n`)).toBe(true);
  });

  it('stops in strict mode and writes nothing', async () => {
    const dir = site({ 'index.html': page('<button onclick="x()">x</button>'), '.htaccess': 'Options -Indexes\n' });
    const err = await generateApacheHeaders({ outDir: dir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApacheHeadersError);
    expect((err as ApacheHeadersError).issues.map((i) => i.code)).toEqual(['csp-event-handlers']);
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe('Options -Indexes\n');
  });

  it('stops when the user .htaccess already sends a CSP (the old __CSP__ template)', async () => {
    const dir = site({ 'index.html': page(''), '.htaccess': 'Header always set Content-Security-Policy "__CSP__"\n' });
    await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-csp-conflict/);
  });

  it('stops before producing a line Apache would reject', async () => {
    const scripts = Array.from({ length: 200 }, (_, i) => `<script>s${i}()</script>`).join('');
    const dir = site({ 'index.html': page(scripts) });
    await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-line-too-long/);
  });

  it('only warns when strict is false', async () => {
    const dir = site({ 'index.html': page('<a href="javascript:x()">x</a>') });
    const warnings: string[] = [];
    const r = await generateApacheHeaders({ outDir: dir, options: { strict: false }, logger: { info() {}, warn: (m) => warnings.push(m), error() {} } });
    expect(r.written).toBe(true);
    expect(warnings.join('\n')).toMatch(/csp-javascript-urls/);
  });

  it('validates header values', async () => {
    const dir = site({ 'index.html': page('') });
    await expect(generateApacheHeaders({ outDir: dir, options: { referrerPolicy: 'strict-origin-when-crossorigin' } })).rejects.toThrow(/referrer-policy/);
    await expect(generateApacheHeaders({ outDir: dir, options: { hsts: { preload: true } } })).rejects.toThrow(/hsts-preload/);
    await expect(generateApacheHeaders({ outDir: dir, options: { headers: { 'X-Frame-Options': 'x' } } })).rejects.toThrow(/header-duplicate/);
  });

  it('honours report-only, disabled CSP, custom headers and HSTS options', async () => {
    const dir = site({ 'index.html': page('') });
    const r = await generateApacheHeaders({
      outDir: dir,
      write: false,
      options: {
        csp: { reportOnly: true, directives: { 'report-uri': '/csp-report' } },
        hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
        headers: { 'Cross-Origin-Resource-Policy': 'same-origin', Server: false },
      },
    });
    expect(r.written).toBe(false);
    expect(existsSync(join(dir, '.htaccess'))).toBe(false);
    expect(r.htaccess.content).toContain('Header always set Content-Security-Policy-Report-Only "');
    expect(r.htaccess.content).toContain('Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"');
    expect(r.htaccess.content).toContain('Header always set Cross-Origin-Resource-Policy "same-origin"');
    expect(r.htaccess.content).toContain('Header always unset Server');
    const none = await generateApacheHeaders({ outDir: dir, write: false, options: { csp: false } });
    expect(none.htaccess.content).not.toMatch(/Content-Security-Policy/);
  });
});

describe('CLI', () => {
  const cli = join(import.meta.dirname, '../../dist/cli.js');

  it('generates from a folder and a config file', () => {
    const dir = site({
      'out/index.html': page('<script>a()</script>'),
      'apache-headers.config.mjs': "export default { frameOptions: 'SAMEORIGIN' };",
    });
    const stdout = execFileSync(process.execPath, [cli, 'out'], { cwd: dir, encoding: 'utf8' });
    expect(stdout).toMatch(/wrote \.htaccess \(created\)/);
    expect(readFileSync(join(dir, 'out/.htaccess'), 'utf8')).toContain('X-Frame-Options "SAMEORIGIN"');
  });

  it('exits with 1 and writes nothing on a failed check', () => {
    const dir = site({ 'dist/index.html': page('<div onclick="x()"></div>') });
    const r = spawnSync(process.execPath, [cli], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/csp-event-handlers/);
    expect(existsSync(join(dir, 'dist/.htaccess'))).toBe(false);
  });

  it('--check writes nothing', () => {
    const dir = site({ 'dist/index.html': page('') });
    const r = spawnSync(process.execPath, [cli, '--check'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, 'dist/.htaccess'))).toBe(false);
  });
});
