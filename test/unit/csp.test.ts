import { describe, expect, it } from 'vitest';
import { addHashes, buildPolicy, checkPolicy, parsePolicy, urlMatchesSources, type Directives } from '../../src/csp.js';
import { emptyScan, scanHtml, type HtmlScan } from '../../src/html.js';
import { resolveOptions, type CspOptions } from '../../src/options.js';

function run(html: string, csp: CspOptions = {}, site = 'https://example.com/') {
  const o = resolveOptions({ csp });
  if (!o.csp) throw new Error('csp disabled');
  const scan: HtmlScan = emptyScan();
  scanHtml(html, 'index.html', o.csp.algorithm, scan);
  const { directives, policy } = buildPolicy(o.csp, scan);
  const issues = checkPolicy({ csp: o.csp, directives, policy, scan, site: new URL(site) });
  return { directives, policy, issues, codes: issues.filter((i) => i.level === 'error').map((i) => i.code), warnings: issues.filter((i) => i.level === 'warning').map((i) => i.code) };
}

describe('buildPolicy', () => {
  it('produces the default policy with the hashes in script-src', () => {
    const { policy, codes } = run('<script>a()</script>');
    expect(codes).toEqual([]);
    expect(policy).toMatch(/^default-src 'self'; script-src 'self' 'sha256-[^']+'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests$/);
  });

  it('round-trips through parsePolicy', () => {
    const { policy, directives } = run('<script>a()</script>');
    expect(parsePolicy(policy)).toEqual(directives);
  });

  it('puts hashes in script-src-elem when it exists', () => {
    const { directives } = run('<script>a()</script>', { directives: { 'script-src-elem': "'self'" } });
    expect((directives.get('script-src-elem') as string[]).some((s) => s.startsWith("'sha256-"))).toBe(true);
    expect(directives.get('script-src')).toEqual(["'self'"]);
  });

  it('creates script-src from default-src when it was removed', () => {
    const d: Directives = new Map([['default-src', ["'self'", 'https://cdn.example.com']]]);
    addHashes(d, 'script', ["'sha256-AAAA'"]);
    expect(d.get('script-src')).toEqual(["'self'", 'https://cdn.example.com', "'sha256-AAAA'"]);
  });

  it('hashes styles when asked', () => {
    const { directives, codes } = run('<style>p{}</style>', { hashStyles: true, directives: { 'style-src': "'self'" } });
    expect(codes).toEqual([]);
    expect((directives.get('style-src') as string[])[1]).toMatch(/^'sha256-/);
  });

  it('supports sha384 / sha512', () => {
    expect(run('<script>a()</script>', { algorithm: 'sha512' }).policy).toContain("'sha512-");
  });
});

describe('checkPolicy — strict checks', () => {
  it('catches keywords written without quotes', () => {
    expect(run('', { directives: { 'img-src': 'self data:' } }).codes).toContain('csp-unquoted-keyword');
    expect(run('', { directives: { 'script-src': 'none' } }).codes).toContain('csp-unquoted-keyword');
  });

  it('catches typos in directive names and unknown keywords', () => {
    expect(run('', { directives: { 'scrpit-src': "'self'" } }).codes).toContain('csp-unknown-directive');
    expect(run('', { directives: { 'img-src': "'selff'" } }).codes).toContain('csp-invalid-keyword');
  });

  it('refuses unsafe script sources', () => {
    expect(run('', { directives: { 'script-src': "'self' 'unsafe-inline'" } }).codes).toContain('csp-unsafe-inline');
    expect(run('', { directives: { 'script-src': "'self' 'unsafe-eval'" } }).codes).toContain('csp-unsafe-eval');
    expect(run('', { directives: { 'script-src': "'self' 'unsafe-eval'" }, allowUnsafeEval: true }).codes).toEqual([]);
    for (const w of ['*', 'https:', 'data:']) {
      expect(run('', { directives: { 'script-src': `'self' ${w}` } }).codes).toContain('csp-script-wildcard');
    }
    expect(run('', { directives: { 'script-src': false, 'default-src': "'self' 'unsafe-inline'" } }).codes).toContain('csp-unsafe-inline');
  });

  it("refuses 'none' mixed with sources (hashes would silently void it)", () => {
    expect(run('<script>a()</script>', { directives: { 'script-src': "'none'" } }).codes).toContain('csp-none-combined');
  });

  it('refuses separators and quotes inside sources', () => {
    expect(run('', { directives: { 'img-src': ["'self'", 'a.com,b.com'] } }).codes).toContain('csp-forbidden-character');
    expect(run('', { directives: { 'img-src': ["'self'", 'a"b'] } }).codes).toContain('csp-forbidden-character');
  });

  it('refuses a policy without any script restriction', () => {
    expect(run('', { replaceDefaults: true, directives: { 'img-src': "'self'" } }).codes).toContain('csp-no-script-src');
  });

  it('reports inline handlers and javascript: URLs', () => {
    expect(run('<button onclick="x()">').codes).toContain('csp-event-handlers');
    expect(run('<a href="javascript:x()">').codes).toContain('csp-javascript-urls');
    expect(run('<button onclick="x()">', { directives: { 'script-src-attr': "'unsafe-inline'" } }).codes).not.toContain('csp-event-handlers');
  });

  it('reports style conflicts', () => {
    // hashes + 'unsafe-inline': valid but misleading (the keyword is ignored) → warning only
    expect(run('<style>p{}</style>', { hashStyles: true }).codes).toEqual([]);
    expect(run('<style>p{}</style>', { hashStyles: true }).warnings).toContain('csp-style-unsafe-inline-ignored');
    expect(run('<style>p{}</style>', { directives: { 'style-src': "'self'" } }).codes).toContain('csp-inline-style-blocked');
    expect(run('<p style="color:red">', { hashStyles: true, directives: { 'style-src': "'self'" } }).codes).toContain('csp-style-attributes');
    expect(run('<p style="color:red">', { hashStyles: true, directives: { 'style-src': "'self'", 'style-src-attr': "'unsafe-inline'" } }).codes).toEqual([]);
    expect(run('<p style="color:red"><style>p{}</style>').codes).toEqual([]);
  });

  it('reports third-party scripts and stylesheets that would be blocked', () => {
    const html = '<script src="https://plausible.io/js/script.js"></script><link rel="stylesheet" href="https://fonts.googleapis.com/css2">';
    const r = run(html);
    expect(r.codes).toEqual(expect.arrayContaining(['csp-blocked-script', 'csp-blocked-style']));
    expect(run(html, { directives: { 'script-src': "'self' https://plausible.io", 'style-src': "'self' 'unsafe-inline' fonts.googleapis.com" } }).codes).toEqual([]);
  });

  it("treats same-site absolute URLs as 'self'", () => {
    expect(run('<script src="https://example.com/a.js"></script><script src="/b.js"></script><script src="c.js"></script>').codes).toEqual([]);
  });

  it("reports 'strict-dynamic' blocks, warns about meta CSP and report-only", () => {
    // a parser-inserted <script src> is blocked under 'strict-dynamic' (no nonce): error, not warning
    expect(run('<script src="/a.js"></script>', { directives: { 'script-src': "'strict-dynamic'" } }).codes).toContain('csp-blocked-script');
    expect(run('<meta http-equiv="content-security-policy" content="x">').warnings).toContain('csp-meta-tag');
    expect(run('', { reportOnly: true }).warnings).toContain('csp-report-only');
  });
});

describe('urlMatchesSources', () => {
  const self = new URL('https://example.com/');
  const m = (u: string, s: string[]) => urlMatchesSources(new URL(u), s, self);
  it('matches hosts, wildcards, schemes, ports and paths', () => {
    expect(m('https://cdn.example.net/a.js', ['cdn.example.net'])).toBe(true);
    expect(m('https://a.cdn.example.net/a.js', ['*.example.net'])).toBe(true);
    expect(m('https://example.net/a.js', ['*.example.net'])).toBe(false);
    expect(m('https://x.org/a.js', ['https:'])).toBe(true);
    expect(m('https://x.org/a.js', ['http://x.org'])).toBe(true); // upgrade allowed
    expect(m('http://x.org/a.js', ['https://x.org'])).toBe(false);
    expect(m('https://x.org:8443/a.js', ['https://x.org'])).toBe(false);
    expect(m('https://x.org:8443/a.js', ['https://x.org:*'])).toBe(true);
    expect(m('https://x.org/lib/a.js', ['https://x.org/lib/'])).toBe(true);
    expect(m('https://x.org/other/a.js', ['https://x.org/lib/'])).toBe(false);
    expect(m('https://x.org/lib/a.js', ['https://x.org/lib/a.js'])).toBe(true);
    expect(m('https://example.com/a.js', ["'self'"])).toBe(true);
    expect(m('https://evil.com/a.js', ["'self'"])).toBe(false);
    expect(m('https://x.org/a.js', ["'none'"])).toBe(false);
  });
});
