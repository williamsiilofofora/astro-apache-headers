/**
 * Regression tests for the second review (0.1.1 → 0.1.2).
 * A = ways to lose the CSP through .htaccess files; B = validator false results.
 */
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders, type GenerateInput } from '../../src/generate.js';
import { BEGIN_MARKER, END_MARKER } from '../../src/htaccess.js';
import type { ApacheHeadersOptions } from '../../src/options.js';

const H = (t: string, alg = 'sha256') => `'${alg}-${createHash(alg).update(t).digest('base64')}'`;
const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'aah-r2-'));
  for (const [name, content] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

/** Runs the generator without writing; returns error codes (strict) and warning codes. */
async function run(files: Record<string, string>, options: ApacheHeadersOptions = {}, extra: Partial<GenerateInput> = {}) {
  const dir = site(files);
  try {
    const r = await generateApacheHeaders({ outDir: dir, options, write: false, site: 'https://site.example', ...extra });
    return { errors: [] as string[], warnings: r.issues.filter((i) => i.level === 'warning').map((i) => i.code), messages: r.issues.map((i) => i.message), dir };
  } catch (e) {
    if (!(e instanceof ApacheHeadersError)) throw e;
    return { errors: e.issues.map((i) => i.code), warnings: [] as string[], messages: e.issues.map((i) => i.message), dir };
  }
}

// ===========================================================================
// A. The CSP must not be removable through .htaccess files
// ===========================================================================
describe('A1. header names are normalised like Apache (trailing colon, case)', () => {
  for (const name of ['Content-Security-Policy:', 'content-security-policy:', 'CONTENT-SECURITY-POLICY']) {
    it(`"Header always unset ${name}" is refused`, async () => {
      expect((await run({ 'index.html': page(''), '.htaccess': `Header always unset ${name}\n` })).errors).toEqual(['htaccess-csp-conflict']);
    });
  }
  it('report-only header with a trailing colon is refused in report-only mode', async () => {
    const r = await run({ 'index.html': page(''), '.htaccess': 'Header unset Content-Security-Policy-Report-Only:\n' }, { csp: { reportOnly: true } });
    expect(r.errors).toEqual(['htaccess-csp-conflict']);
  });
  it('other managed headers too: "X-Frame-Options:" is a conflict like "X-Frame-Options"', async () => {
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header set X-Frame-Options: SAMEORIGIN\n' })).errors).toEqual(['htaccess-header-conflict']);
  });
});

describe('A2. markers are only trusted in files the generator rewrites', () => {
  it('in a subfolder .htaccess, lines between markers are checked', async () => {
    const r = await run({ 'index.html': page(''), 'docs/.htaccess': `${BEGIN_MARKER}\nHeader always unset Content-Security-Policy\n${END_MARKER}\n` });
    expect(r.errors).toEqual(['htaccess-csp-conflict']);
  });
  it('in the root .htaccess, the old block content is ignored (it is replaced)', async () => {
    const r = await run({ 'index.html': page(''), '.htaccess': `${BEGIN_MARKER}\nHeader always unset Content-Security-Policy\n${END_MARKER}\n` });
    expect(r.errors).toEqual([]);
  });
});

describe('A3. the generated block must apply to the whole site', () => {
  for (const [label, open, close] of [
    ['<Files>', '<Files "about.html">', '</Files>'],
    ['<If>', '<If "%{REQUEST_URI} == \'/x\'">', '</If>'],
    ['<IfModule> of a missing module', '<IfModule mod_nothing.c>', '</IfModule>'],
    ['<FilesMatch>', '<FilesMatch "\\.css$">', '</FilesMatch>'],
  ] as const) {
    it(`markers inside ${label} are refused`, async () => {
      const r = await run({ 'index.html': page(''), '.htaccess': `${open}\n${BEGIN_MARKER}\n${END_MARKER}\n${close}\n` });
      expect(r.errors).toEqual(['htaccess-block-scope']);
    });
  }
  it('markers at top level, between sections, are accepted', async () => {
    const r = await run({ 'index.html': page(''), '.htaccess': `<IfModule mod_rewrite.c>\nRewriteEngine On\n</IfModule>\n${BEGIN_MARKER}\n${END_MARKER}\n<Files "x">\nRequire all denied\n</Files>\n` });
    expect(r.errors).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('A4. links: never write through a link, never skip a linked .htaccess', () => {
  it('a root .htaccess that is a symbolic link is refused before writing', async () => {
    const dir = site({ 'index.html': page(''), 'elsewhere.txt': 'ORIGINAL\n' });
    symlinkSync(join(dir, 'elsewhere.txt'), join(dir, '.htaccess'));
    await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-link/);
    expect(readFileSync(join(dir, 'elsewhere.txt'), 'utf8')).toBe('ORIGINAL\n');
  });
  it('an assets .htaccess linked to the root one is refused before writing', async () => {
    const dir = site({ 'index.html': page(''), '.htaccess': 'Options -Indexes\n', '_astro/a.js': '' });
    symlinkSync(join(dir, '.htaccess'), join(dir, '_astro/.htaccess'));
    await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-link/);
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe('Options -Indexes\n');
  });
  it('an assets .htaccess hard-linked to the root one is refused before writing', async () => {
    const dir = site({ 'index.html': page(''), '.htaccess': 'Options -Indexes\n', '_astro/a.js': '' });
    linkSync(join(dir, '.htaccess'), join(dir, '_astro/.htaccess'));
    await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-link/);
    expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe('Options -Indexes\n');
  });
  it('a subfolder .htaccess that is a link cannot be verified: refused', async () => {
    const dir = site({ 'index.html': page(''), 'shared.conf': 'Header always unset Content-Security-Policy\n', 'docs/index.html': page('') });
    symlinkSync(join(dir, 'shared.conf'), join(dir, 'docs/.htaccess'));
    await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-link/);
  });
  it('a linked folder is reported (its pages and .htaccess are not scanned)', async () => {
    const outside = site({ '.htaccess': 'Header always unset Content-Security-Policy\n', 'index.html': page('<script>x()</script>') });
    const dir = site({ 'index.html': page('') });
    symlinkSync(outside, join(dir, 'linked'));
    await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/linked-folder/);
  });
});

// ===========================================================================
// B. Validator: each inline element and attribute must really be allowed
// ===========================================================================
describe('B1. each <style> element is checked against the list', () => {
  it('a hash for another style does not allow this one', async () => {
    const r = await run({ 'index.html': page('<style>h1{}</style>') }, { csp: { directives: { 'style-src': `'self' ${H('p{}')}` } } });
    expect(r.errors).toEqual(['csp-inline-style-blocked']);
    expect(r.messages[0]).toMatch(/index\.html/);
  });
  it('the right hash (any algorithm) allows it', async () => {
    expect((await run({ 'index.html': page('<style>h1{}</style>') }, { csp: { directives: { 'style-src': `'self' ${H('h1{}', 'sha384')}` } } })).errors).toEqual([]);
  });
  it('a nonce allows only elements that carry it', async () => {
    const pol = { csp: { directives: { 'style-src': "'self' 'nonce-abc123'" } } };
    expect((await run({ 'index.html': page('<style nonce="abc123">h1{}</style>') }, pol)).errors).toEqual([]);
    expect((await run({ 'index.html': page('<style>h1{}</style>') }, pol)).errors).toEqual(['csp-inline-style-blocked']);
  });
});

describe('B2. sandbox without allow-scripts blocks every script', () => {
  it('is an error when the site has scripts', async () => {
    expect((await run({ 'index.html': page('<script>start()</script>') }, { csp: { directives: { sandbox: true } } })).errors).toEqual(['csp-sandbox-scripts']);
    expect((await run({ 'index.html': page('<script src="/a.js"></script>') }, { csp: { directives: { sandbox: 'allow-forms' } } })).errors).toEqual(['csp-sandbox-scripts']);
  });
  it('is fine with allow-scripts, or without scripts', async () => {
    expect((await run({ 'index.html': page('<script>start()</script>') }, { csp: { directives: { sandbox: 'allow-scripts allow-same-origin' } } })).errors).toEqual([]);
    expect((await run({ 'index.html': page('<p>x</p>') }, { csp: { directives: { sandbox: true } } })).errors).toEqual([]);
  });
});

describe('B3. hashScripts: false still checks that every inline script is allowed', () => {
  it('error when nothing allows the script', async () => {
    expect((await run({ 'index.html': page('<script>start()</script>') }, { csp: { hashScripts: false } })).errors).toEqual(['csp-inline-script-blocked']);
  });
  it('success with a hand-written hash, and no misleading warning', async () => {
    const r = await run({ 'index.html': page('<script>start()</script>') }, { csp: { hashScripts: false, directives: { 'script-src': `'self' ${H('start()')}` } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
});

describe("B4. 'strict-dynamic' blocks parser-inserted external scripts", () => {
  const pol = { csp: { directives: { 'script-src': "'self' 'strict-dynamic'" } } };
  it('error naming the script', async () => {
    const r = await run({ 'index.html': page('<script src="/app.js"></script>') }, pol);
    expect(r.errors).toEqual(['csp-blocked-script']);
    expect(r.messages[0]).toMatch(/\/app\.js/);
  });
  it('a matching nonce allows it', async () => {
    const r = await run({ 'index.html': page('<script nonce="n0nce" src="/app.js"></script>') }, { csp: { directives: { 'script-src': "'self' 'strict-dynamic' 'nonce-n0nce'" } } });
    expect(r.errors).toEqual([]);
  });
});

describe('B5. a <base> refused by base-uri is reported and ignored for URL resolution', () => {
  it('reports the base, resolves scripts from the page', async () => {
    const r = await run({ 'index.html': page('<base href="https://cdn.example/"><script src="app.js"></script>') });
    expect(r.errors).toEqual(['csp-blocked-base']);
  });
  it('an allowed base is used', async () => {
    const r = await run({ 'index.html': page('<base href="https://cdn.example/"><script src="app.js"></script>') }, { csp: { directives: { 'base-uri': "'self' https://cdn.example" } } });
    expect(r.errors).toEqual(['csp-blocked-script']);
  });
});

describe('B6. paths are compared segment by segment (CSP3)', () => {
  const pol = { csp: { directives: { 'script-src': "'self' https://cdn.example/a/b.js" } } };
  it('%2F: blocked by the CSP3 rule, allowed by Chromium → warning, not silence', async () => {
    const r = await run({ 'index.html': page('<script src="https://cdn.example/a%2Fb.js"></script>') }, pol);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('csp-path-encoding');
  });
  it('a different path is blocked under both readings → error', async () => {
    expect((await run({ 'index.html': page('<script src="https://cdn.example/a/c.js"></script>') }, pol)).errors).toEqual(['csp-blocked-script']);
    expect((await run({ 'index.html': page('<script src="https://cdn.example/a%2Fc.js"></script>') }, pol)).errors).toEqual(['csp-blocked-script']);
  });
  it('the same path still matches, encoded or not', async () => {
    expect((await run({ 'index.html': page('<script src="https://cdn.example/a/b.js"></script>') }, pol)).errors).toEqual([]);
    expect((await run({ 'index.html': page('<script src="https://cdn.example/a/%62.js"></script>') }, pol)).errors).toEqual([]);
  });
  it('directory sources match below, not beside', async () => {
    const dir = { csp: { directives: { 'script-src': "'self' https://cdn.example/lib/" } } };
    expect((await run({ 'index.html': page('<script src="https://cdn.example/lib/x/y.js"></script>') }, dir)).errors).toEqual([]);
    expect((await run({ 'index.html': page('<script src="https://cdn.example/library.js"></script>') }, dir)).errors).toEqual(['csp-blocked-script']);
  });
});

describe("B7. 'unsafe-hashes' allows exactly the hashed attribute values", () => {
  it('style attribute', async () => {
    const pol = { csp: { directives: { 'style-src-attr': `'unsafe-hashes' ${H('color:red')}` } } };
    expect((await run({ 'index.html': page('<p style="color:red">x</p>') }, pol)).errors).toEqual([]);
    expect((await run({ 'index.html': page('<p style="color:blue">x</p>') }, pol)).errors).toEqual(['csp-style-attributes']);
  });
  it('event handler', async () => {
    const pol = { csp: { directives: { 'script-src-attr': `'unsafe-hashes' ${H('go()')}` } } };
    expect((await run({ 'index.html': page('<button onclick="go()">x</button>') }, pol)).errors).toEqual([]);
    expect((await run({ 'index.html': page('<button onclick="stop()">x</button>') }, pol)).errors).toEqual(['csp-event-handlers']);
  });
  it("a hash without 'unsafe-hashes' does not allow attributes", async () => {
    const pol = { csp: { directives: { 'style-src-attr': H('color:red') } } };
    expect((await run({ 'index.html': page('<p style="color:red">x</p>') }, pol)).errors).toEqual(['csp-style-attributes']);
  });
});

describe('B8. an empty source list is valid (it blocks everything)', () => {
  it("is accepted with a warning suggesting 'none'", async () => {
    const r = await run({ 'index.html': page('') }, { csp: { directives: { 'img-src': [] } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('csp-empty-directive');
  });
});
