/**
 * Regression tests for the review of 0.1.0. Each block names the problem it covers.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPolicy, checkPolicy } from '../../src/csp.js';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import { emptyScan, scanHtml } from '../../src/html.js';
import { checkHtaccess, renderRootBlock } from '../../src/htaccess.js';
import { resolveOptions, type CspOptions } from '../../src/options.js';

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'aah-reg-'));
  for (const [name, content] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}
const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const codesOf = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (x: unknown) => x);
  if (!(e instanceof ApacheHeadersError)) throw new Error(`expected ApacheHeadersError, got ${String(e)}`);
  return e.issues;
};

// ---------------------------------------------------------------------------
// 1. An `unset` (or any other action) on the managed CSP header after the block
// ---------------------------------------------------------------------------
describe('1. directives that remove or alter the managed CSP header', () => {
  const policy = "default-src 'self'";
  const block = (name: string) => renderRootBlock({ headers: [{ name, value: policy, always: true }], removePoweredBy: false, htmlCacheControl: false, version: 't' });

  for (const name of ['Content-Security-Policy', 'Content-Security-Policy-Report-Only']) {
    for (const directive of [`Header always unset ${name}`, `Header unset ${name}`, `Header onsuccess unset ${name}`, `Header always edit ${name} "'self'" "*"`, `Header always append ${name} "script-src *"`]) {
      it(`${name}: "${directive}" after the block is refused with its line number`, () => {
        const content = `${block(name)}\n# user rules\n${directive}\n`;
        const issues = checkHtaccess(content, { cspHeader: name, policy, managed: [{ name, value: policy, always: true }] });
        const line = content.split('\n').findIndex((l) => l === directive) + 1;
        expect(issues.map((i) => i.code)).toContain('htaccess-csp-conflict');
        expect(issues.find((i) => i.code === 'htaccess-csp-conflict')!.message).toContain(`line ${line}`);
      });
    }
  }

  it('the build stops before writing, and the existing file is untouched', async () => {
    const original = 'Options -Indexes\n# BEGIN astro-apache-headers\n# END astro-apache-headers\nHeader always unset Content-Security-Policy\n';
    const dir = site({ 'index.html': page(''), '.htaccess': original });
    const issues = await codesOf(generateApacheHeaders({ outDir: dir }));
    expect(issues.map((i) => i.code)).toEqual(['htaccess-csp-conflict']);
    expect(issues[0]!.message).toMatch(/line 4/);
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe(original);
  });

  it('report-only mode: unsetting Content-Security-Policy-Report-Only is refused', async () => {
    const dir = site({ 'index.html': page(''), '.htaccess': 'Header unset Content-Security-Policy-Report-Only\n' });
    const issues = await codesOf(generateApacheHeaders({ outDir: dir, options: { csp: { reportOnly: true } } }));
    expect(issues.map((i) => i.code)).toEqual(['htaccess-csp-conflict']);
  });

  it('a .htaccess in a subfolder that removes the CSP is refused too', async () => {
    const dir = site({ 'index.html': page(''), 'blog/index.html': page(''), 'blog/.htaccess': 'Header always unset Content-Security-Policy\n' });
    const issues = await codesOf(generateApacheHeaders({ outDir: dir }));
    expect(issues.map((i) => i.code)).toEqual(['htaccess-csp-conflict']);
    expect(issues[0]!.message).toMatch(/blog\/\.htaccess/);
  });
});

// ---------------------------------------------------------------------------
// 2. The assets folder must be a real subfolder of the output directory
// ---------------------------------------------------------------------------
describe('2. assets folder validation', () => {
  const original = 'Options -Indexes\n';
  for (const bad of ['.', './', '', '../', '..', '../outside', '_astro/../', '_astro/../..', '/tmp']) {
    it(`assetsDir ${JSON.stringify(bad)} is refused and nothing is written`, async () => {
      const dir = site({ 'out/index.html': page(''), 'out/.htaccess': original, 'out/_astro/a.js': '', '.htaccess': 'PARENT\n' });
      const out = join(dir, 'out');
      const issues = await codesOf(generateApacheHeaders({ outDir: out, assetsDir: bad }));
      expect(issues.map((i) => i.code)).toEqual(['assets-dir']);
      expect(readFileSync(join(out, '.htaccess'), 'utf8')).toBe(original);
      expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe('PARENT\n');
    });
  }

  it('the CLI refuses --assets . and leaves the files alone', () => {
    const dir = site({ 'dist/index.html': page(''), 'dist/.htaccess': original });
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '../../dist/cli.js'), '--assets', '.'], { cwd: dir, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/assets-dir/);
    expect(readFileSync(join(dir, 'dist/.htaccess'), 'utf8')).toBe(original);
  });

  it('a valid custom nested folder works', async () => {
    const dir = site({ 'index.html': page(''), 'static/build/a.js': '' });
    const r = await generateApacheHeaders({ outDir: dir, assetsDir: 'static/build' });
    expect(r.assetsHtaccess?.path).toBe(join(dir, 'static/build/.htaccess'));
    expect(readFileSync(join(dir, 'static/build/.htaccess'), 'utf8')).toContain('immutable');
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toContain('Content-Security-Policy');
  });
});

// ---------------------------------------------------------------------------
// 3. csp: false keeps a hand-written CSP
// ---------------------------------------------------------------------------
describe('3. csp: false keeps an existing CSP', () => {
  it('generation succeeds, the manual directive is kept, the other headers are generated', async () => {
    const manual = `Header always set Content-Security-Policy "default-src 'self'; script-src 'self'"`;
    const dir = site({ 'index.html': page('<script>a()</script>'), '.htaccess': `${manual}\n` });
    const r = await generateApacheHeaders({ outDir: dir, options: { csp: false } });
    const ht = readFileSync(join(dir, '.htaccess'), 'utf8');
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(ht.startsWith(`${manual}\n`)).toBe(true);
    expect(ht.match(/Content-Security-Policy/g)).toHaveLength(1);
    expect(ht).toContain('Header always set X-Frame-Options "DENY"');
    expect(ht).toContain('Header always set Strict-Transport-Security');
  });
});

// ---------------------------------------------------------------------------
// 4 & 5. CSP validator
// ---------------------------------------------------------------------------
function check(html: string, csp: CspOptions, file = 'index.html', extra: { site?: string; base?: string } = {}) {
  const o = resolveOptions({ csp });
  if (!o.csp) throw new Error('csp');
  const scan = emptyScan();
  scanHtml(html, file, o.csp.algorithm, scan);
  const { directives, policy } = buildPolicy(o.csp, scan);
  return checkPolicy({ csp: o.csp, directives, policy, scan, site: new URL(extra.site ?? 'https://example.com/'), base: extra.base ?? '/' })
    .filter((i) => i.level === 'error').map((i) => i.code);
}

describe('4. style attributes follow style-src-attr → style-src → default-src', () => {
  it('no false refusal: style-src allows inline, style-src-elem does not', () => {
    expect(check('<p style="color:red">x</p>', { directives: { 'style-src': "'self' 'unsafe-inline'", 'style-src-elem': "'self'" } })).toEqual([]);
  });
  it('no false acceptance: style-src-elem allows inline, style-src does not', () => {
    expect(check('<p style="color:red">x</p>', { directives: { 'style-src': "'self'", 'style-src-elem': "'self' 'unsafe-inline'" } })).toContain('csp-style-attributes');
  });
  it('style-src-attr wins over both', () => {
    expect(check('<p style="color:red">x</p>', { directives: { 'style-src': "'self'", 'style-src-attr': "'unsafe-inline'" } })).toEqual([]);
    expect(check('<p style="color:red">x</p>', { directives: { 'style-src': "'self' 'unsafe-inline'", 'style-src-attr': "'none'" } })).toContain('csp-style-attributes');
  });
  it('falls back to default-src when no style directive exists', () => {
    expect(check('<p style="color:red">x</p>', { directives: { 'style-src': false, 'default-src': "'self'" } })).toContain('csp-style-attributes');
  });
  it('<style> elements still follow style-src-elem → style-src → default-src', () => {
    expect(check('<style>p{}</style>', { directives: { 'style-src': "'self' 'unsafe-inline'", 'style-src-elem': "'self'" } })).toContain('csp-inline-style-blocked');
    expect(check('<style>p{}</style>', { directives: { 'style-src': "'self'", 'style-src-elem': "'self' 'unsafe-inline'" } })).toEqual([]);
  });
});

describe('5. external resources: path case and page URL', () => {
  it('resolves ./app.js against the URL of a nested page (docs/index.html → /docs/)', () => {
    const csp = { directives: { 'script-src': "'self'" } };
    const policyForPath = { directives: { 'script-src': 'https://example.com/docs/app.js' } };
    // exact-path source: allowed only if ./app.js is resolved to /docs/app.js
    expect(check('<script src="./app.js"></script>', policyForPath, 'docs/index.html')).toEqual([]);
    expect(check('<script src="./app.js"></script>', policyForPath, 'index.html')).toContain('csp-blocked-script');
    expect(check('<script src="./app.js"></script>', csp, 'docs/index.html')).toEqual([]);
  });

  it('keeps the case of the path in sources (paths are case-sensitive)', () => {
    const pol = { directives: { 'script-src': 'https://cdn.example.net/Lib/App.js' } };
    expect(check('<script src="https://cdn.example.net/Lib/App.js"></script>', pol)).toEqual([]);
    expect(check('<script src="https://cdn.example.net/lib/app.js"></script>', pol)).toContain('csp-blocked-script');
    const dir = { directives: { 'style-src': "'self' 'unsafe-inline' https://CDN.Example.net/Styles/" } };
    expect(check('<link rel="stylesheet" href="https://cdn.example.net/Styles/a.css">', dir)).toEqual([]);
    expect(check('<link rel="stylesheet" href="https://cdn.example.net/styles/a.css">', dir)).toContain('csp-blocked-style');
  });

  it('uses <base href> and Astro base when present', () => {
    const pol = { directives: { 'script-src': 'https://example.com/assets/app.js' } };
    expect(check('<base href="/assets/"><script src="app.js"></script>', pol, 'docs/index.html')).toEqual([]);
    const blog = { directives: { 'script-src': 'https://example.com/blog/docs/app.js' } };
    expect(check('<script src="./app.js"></script>', blog, 'docs/index.html', { base: '/blog/' })).toEqual([]);
  });

  it('file-format pages resolve against their own folder', () => {
    const pol = { directives: { 'script-src': 'https://example.com/docs/app.js' } };
    expect(check('<script src="app.js"></script>', pol, 'docs/intro.html')).toEqual([]);
  });
});
