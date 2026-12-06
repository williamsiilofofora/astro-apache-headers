/**
 * Regression tests for the review of 0.1.2 (→ 0.1.3).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import type { ApacheHeadersOptions } from '../../src/options.js';

const SRI = (t: string, alg = 'sha256') => `${alg}-${createHash(alg).update(t).digest('base64')}`;
const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const JS = 'window.__app = 1;';

async function run(files: Record<string, string>, options: ApacheHeadersOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aah-r3-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  try {
    const r = await generateApacheHeaders({ outDir: dir, options, write: false, site: 'https://site.example' });
    return { errors: [] as string[], warnings: r.issues.filter((i) => i.level === 'warning').map((i) => i.code), messages: r.issues.map((i) => i.message) };
  } catch (e) {
    if (!(e instanceof ApacheHeadersError)) throw e;
    return { errors: e.issues.map((i) => i.code), warnings: [] as string[], messages: e.issues.map((i) => i.message) };
  }
}

describe('1. integrity: every recognised SRI hash must be in the policy (checked in Chromium: one missing → blocked)', () => {
  const html = page(`<script src="/app.js" integrity="${SRI(JS)} ${SRI(JS, 'sha384')}"></script>`);
  it('only the SHA-256 hash listed → blocked', async () => {
    expect((await run({ 'index.html': html }, { csp: { directives: { 'script-src': `'${SRI(JS)}'` } } })).errors).toEqual(['csp-blocked-script']);
  });
  it('both hashes listed → allowed (with the browser-support warning)', async () => {
    const r = await run({ 'index.html': html }, { csp: { directives: { 'script-src': `'${SRI(JS)}' '${SRI(JS, 'sha384')}'` } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('csp-integrity-only');
  });
  it('unsupported SRI algorithms and options are ignored, like browsers do', async () => {
    const h = page(`<script src="/app.js" integrity="md5-abc ${SRI(JS)}?opt"></script>`);
    expect((await run({ 'index.html': h }, { csp: { directives: { 'script-src': `'${SRI(JS)}'` } } })).errors).toEqual([]);
  });
});

describe('2. Header echo takes a regular expression (it copies request headers into the response)', () => {
  it('a pattern matching the managed CSP header is refused', async () => {
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo ^Content-Security\n' })).errors).toEqual(['htaccess-csp-conflict']);
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo .*\n' })).errors).toContain('htaccess-csp-conflict');
  });
  it('a pattern matching another managed header is a conflict', async () => {
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo ^X-Frame-Options$\n' })).errors).toEqual(['htaccess-header-conflict']);
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo (?i)x-frame\n' })).errors).toEqual(['htaccess-header-conflict']);
  });
  it('a pattern matching nothing managed is fine', async () => {
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo ^X-Request-Id$\n' })).errors).toEqual([]);
  });
  it('a pattern that cannot be checked is reported', async () => {
    expect((await run({ 'index.html': page(''), '.htaccess': 'Header echo ^(?>X-Frame)\n' })).errors).toEqual(['htaccess-unverifiable']);
  });
});

describe('3. values of non-source-list directives are checked', () => {
  it("require-trusted-types-for accepts only 'script'", async () => {
    const r = await run({ 'index.html': page('') }, { csp: { directives: { 'require-trusted-types-for': "'scripts'" } } });
    expect(r.errors).toEqual(['csp-invalid-value']);
    expect(r.messages[0]).toMatch(/'script'/);
    expect((await run({ 'index.html': page('') }, { csp: { directives: { 'require-trusted-types-for': "'script'" } } })).errors).toEqual([]);
  });
  it('sandbox flags and webrtc values are checked', async () => {
    expect((await run({ 'index.html': page('') }, { csp: { directives: { sandbox: 'allow-scripts allow-form' } } })).errors).toEqual(['csp-invalid-value']);
    expect((await run({ 'index.html': page('') }, { csp: { directives: { webrtc: "'allow'" } } })).errors).toEqual([]);
    expect((await run({ 'index.html': page('') }, { csp: { directives: { webrtc: 'allow' } } })).errors).toEqual(['csp-invalid-value']);
  });
});

describe("4. speculation rules are allowed by 'inline-speculation-rules'", () => {
  const rules = '<script type="speculationrules">{"prefetch":[]}</script>';
  const pol = { csp: { hashScripts: false, directives: { 'script-src': "'self' 'inline-speculation-rules'" } } };
  it('accepted with the keyword', async () => {
    expect((await run({ 'index.html': page(rules) }, pol)).errors).toEqual([]);
  });
  it('an ordinary inline script on the same page is still checked', async () => {
    expect((await run({ 'index.html': page(`${rules}<script>run()</script>`) }, pol)).errors).toEqual(['csp-inline-script-blocked']);
  });
  it('the keyword does not allow ordinary scripts', async () => {
    expect((await run({ 'index.html': page('<script>run()</script>') }, pol)).errors).toEqual(['csp-inline-script-blocked']);
  });
});

describe('5. only real event handler attributes count', () => {
  it('<p once="true"> is not an event handler', async () => {
    expect((await run({ 'index.html': page('<p once="true" one="1" online-id="x">x</p>') })).errors).toEqual([]);
  });
  it('onclick, ontouchstart and SVG onbegin still are', async () => {
    expect((await run({ 'index.html': page('<button onclick="go()">x</button>') })).errors).toEqual(['csp-event-handlers']);
    expect((await run({ 'index.html': page('<div ontouchstart="go()">x</div>') })).errors).toEqual(['csp-event-handlers']);
    expect((await run({ 'index.html': page('<svg><animate onbegin="go()"/></svg>') })).errors).toEqual(['csp-event-handlers']);
  });
});

describe('6. a boolean on a source-list directive does not crash', () => {
  it("'default-src': true is an empty list: warning, no exception", async () => {
    const r = await run({ 'index.html': page('<p>x</p>') }, { csp: { directives: { 'default-src': true, 'object-src': false } } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('csp-empty-directive');
  });
  it('true on any source-list directive, with scripts on the page, gives normal diagnostics', async () => {
    const html = page('<script>x()</script><p style="a:b">x</p>');
    const dirs = { 'default-src': true, 'script-src': false, 'style-src': true } as const;
    // hashScripts on: the hash is added (script-src is created from the empty default-src) → only the style attribute is blocked
    expect((await run({ 'index.html': html }, { csp: { directives: dirs } })).errors).toEqual(['csp-style-attributes']);
    // hashScripts off: the empty list blocks the script too
    expect((await run({ 'index.html': html }, { csp: { hashScripts: false, directives: dirs } })).errors).toEqual(['csp-inline-script-blocked', 'csp-style-attributes']);
  });
});
