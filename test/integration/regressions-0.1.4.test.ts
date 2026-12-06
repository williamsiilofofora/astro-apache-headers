/**
 * Regression tests for the review of 0.1.3 (→ 0.1.4).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import { echoMatcher } from '../../src/htaccess.js';
import type { CspDirectiveValue } from '../../src/options.js';

async function run(files: Record<string, string>, directives: Record<string, CspDirectiveValue> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aah-r4-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, n), c);
  try {
    const r = await generateApacheHeaders({ outDir: dir, write: false, options: { csp: { directives } } });
    return { errors: [] as string[], warnings: r.issues.filter((i) => i.level === 'warning').map((i) => i.code), messages: r.issues.map((i) => i.message), policy: r.policy };
  } catch (e) {
    if (!(e instanceof ApacheHeadersError)) throw e;
    return { errors: e.issues.map((i) => i.code), warnings: [] as string[], messages: e.issues.map((i) => i.message), policy: undefined };
  }
}

describe('1. Header echo: only patterns whose meaning is the same in PCRE and JavaScript are analysed', () => {
  it('POSIX classes are unverifiable (PCRE: [[:alpha:]] matches "Example"; JavaScript reads it differently)', () => {
    expect(echoMatcher('^[[:alpha:]]+$')).toBeUndefined();
    expect(echoMatcher('^X-[[:digit:]]$')).toBeUndefined();
  });
  it('in a .htaccess: reported as unverifiable (Apache checked: it copies X-Frame-Options)', async () => {
    expect((await run({ '.htaccess': 'Header echo ^[[:alpha:]-]+$\n' })).errors).toEqual(['htaccess-unverifiable']);
  });
  for (const p of ['^(?>X)', 'X++', 'X*+', '\\QX\\E', '\\x{58}', '\\p{L}+', '(?<n>X)\\k<n>', '\\1', 'X{2', '(?s)X', '(?i:x)', '[[=a=]]', '\\R', '\\h', '\\K', '(*UTF)X', '(?#c)X', 'X{,2}', '\\cX', '\\0', '\\N']) {
    it(`unsupported construct ${JSON.stringify(p)} → unverifiable`, () => {
      expect(echoMatcher(p)).toBeUndefined();
    });
  }
  it('simple patterns are still analysed, with the same meaning as PCRE', () => {
    const cases: Array<[string, string, boolean]> = [
      ['^X-Frame-Options$', 'X-Frame-Options', true],
      ['^X-Frame', 'x-frame-options', true], // over-approximation: request header names come in any case
      ['^Content-Security', 'Content-Security-Policy', true],
      ['.*', 'X-Frame-Options', true],
      ['^X-(Request|Trace)-Id$', 'X-Request-Id', true],
      ['^X-(?:Request|Trace)-Id$', 'X-Frame-Options', false],
      ['^X-[A-Z]+-Options$', 'X-Frame-Options', true],
      ['^X-\\w+$', 'X-Frame-Options', false],
      ['^X-\\w+$', 'X-Frame', true],
      ['^X\\-Frame\\.Options$', 'X-Frame.Options', true],
      ['^[^:]{3,20}$', 'X-Frame-Options', true],
      ['(?i)^x-frame', 'X-Frame-Options', true],
      ['^X-Request-Id$', 'X-Frame-Options', false],
    ];
    for (const [pattern, name, expected] of cases) {
      const m = echoMatcher(pattern);
      expect(m, pattern).toBeDefined();
      expect(m!(name), `${pattern} on ${name}`).toBe(expected);
    }
  });
});

describe('2. directives that require a value', () => {
  it("require-trusted-types-for: [] is an error (it would not enable the protection)", async () => {
    const r = await run({}, { 'require-trusted-types-for': [] });
    expect(r.errors).toEqual(['csp-invalid-value']);
    expect(r.messages[0]).toMatch(/'script'/);
  });
  it('report-to: [] is an error (missing endpoint name)', async () => {
    const r = await run({}, { 'report-to': [] });
    expect(r.errors).toEqual(['csp-invalid-value']);
    expect(r.messages[0]).toMatch(/endpoint/);
  });
  it("report-to: ['alpha beta'] is an error (one item, two words in the header)", async () => {
    expect((await run({}, { 'report-to': ['alpha beta'] })).errors).toContain('csp-forbidden-character');
  });
  it('report-to with one valid name passes; an invalid token is refused', async () => {
    expect((await run({}, { 'report-to': 'csp-endpoint' })).errors).toEqual([]);
    expect((await run({}, { 'report-to': 'a/b' })).errors).toEqual(['csp-invalid-value']);
  });
  it('report-uri: [] and webrtc: [] are errors', async () => {
    expect((await run({}, { 'report-uri': [] })).errors).toEqual(['csp-invalid-value']);
    expect((await run({}, { webrtc: [] })).errors).toEqual(['csp-invalid-value']);
  });
  it('an array item with spaces is refused in any directive (it would become several sources)', async () => {
    expect((await run({}, { 'img-src': ["'self' data:"] })).errors).toEqual(['csp-forbidden-character']);
  });
  it('real empty source lists keep their behaviour (warning), and sandbox / trusted-types may be empty', async () => {
    const r = await run({}, { 'img-src': [] });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toContain('csp-empty-directive');
    expect((await run({}, { sandbox: true, 'trusted-types': [] })).errors).toEqual([]);
  });
});
