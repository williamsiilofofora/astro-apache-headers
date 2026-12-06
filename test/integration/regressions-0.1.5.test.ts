/**
 * Regression tests for the review of 0.1.4 (→ 0.1.5).
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import { echoMatcher } from '../../src/htaccess.js';
import type { CspDirectiveValue } from '../../src/options.js';

async function run(files: Record<string, string>, directives: Record<string, CspDirectiveValue> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aah-r5-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, n), c);
  try {
    const r = await generateApacheHeaders({ outDir: dir, write: false, options: { csp: { directives } } });
    return { errors: [] as string[], policy: r.policy };
  } catch (e) {
    if (!(e instanceof ApacheHeadersError)) throw e;
    return { errors: e.issues.map((i) => i.code), policy: undefined };
  }
}

describe('1. Header echo: negated classes that depend on letter case are unverifiable', () => {
  it('^[^A]$ (PCRE matches "a") is unverifiable', () => {
    expect(echoMatcher('^[^A]$')).toBeUndefined();
  });
  it('^[^x]-Frame-Options$ in a .htaccess is reported (Apache checked: it copies X-Frame-Options)', async () => {
    expect((await run({ '.htaccess': 'Header echo ^[^x]-Frame-Options$\n' })).errors).toEqual(['htaccess-unverifiable']);
  });
  for (const p of ['[^a-z]', '[^A-Z0-9]', '^X-[^e]', '[^\\x41]', '[^B-D]']) {
    it(`${p} → unverifiable`, () => expect(echoMatcher(p)).toBeUndefined());
  }
  it('negated classes without letters keep being analysed, and give the same answer as PCRE', () => {
    expect(echoMatcher('^[^:]+$')!('X-Frame-Options')).toBe(true);
    expect(echoMatcher('^X-[^0-9]+$')!('X-Frame-Options')).toBe(true);
    expect(echoMatcher('^[^-]+$')!('X-Frame-Options')).toBe(false);
    expect(echoMatcher('^[^\\d]+$')!('X-Frame-Options')).toBe(true);
    expect(echoMatcher('^[^\\W]+$')!('X-Frame-Options')).toBe(false); // \W is the same in both cases
  });
  it('without negated classes, "any casing" matching is kept (over-approximation)', () => {
    expect(echoMatcher('^x-frame-options$')!('X-Frame-Options')).toBe(true);
    expect(echoMatcher('^X-[a-z]+-Options$')!('X-Frame-Options')).toBe(true);
  });
});

describe('2. report-uri: each value must be a valid URL reference', () => {
  it('a malformed URL is an error', async () => {
    expect((await run({}, { 'report-uri': 'https://[' })).errors).toEqual(['csp-invalid-value']);
  });
  it('absolute and relative references are accepted', async () => {
    expect((await run({}, { 'report-uri': '/csp-report' })).errors).toEqual([]);
    expect((await run({}, { 'report-uri': ['https://report.example.com/csp', '/csp-report?site=1'] })).errors).toEqual([]);
  });
});

describe('3. release files', () => {
  it('package-lock.json has the same version as package.json', () => {
    const root = join(import.meta.dirname, '../..');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
  });
});
