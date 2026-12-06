/**
 * Regression tests for the review of 0.1.5 (→ 0.1.6).
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApacheHeadersError, generateApacheHeaders } from '../../src/generate.js';
import { echoMatcher } from '../../src/htaccess.js';

describe('1. Header echo: each bound of a range must be a single character', () => {
  for (const p of [String.raw`^[0-\w]$`, String.raw`[a-\d]`, String.raw`[!-\S]`, String.raw`[\w-0]`, String.raw`[\d-z]`, String.raw`[0-\x41]`]) {
    it(`${p} → unverifiable (PCRE2 refuses or reads it differently)`, () => expect(echoMatcher(p)).toBeUndefined());
  }
  it('in a .htaccess: reported (Apache checked: "Header echo regex could not be compiled", HTTP 500 on every page)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aah-r6-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    writeFileSync(join(dir, '.htaccess'), 'Header echo ^[0-\\w]$\n');
    const err = await generateApacheHeaders({ outDir: dir, write: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApacheHeadersError);
    expect((err as ApacheHeadersError).issues.map((i) => i.code)).toEqual(['htaccess-unverifiable']);
  });
  it('ranges between single characters, escaped or not, are still analysed', () => {
    expect(echoMatcher('^X-[0-9]+$')!('X-12')).toBe(true);
    expect(echoMatcher(String.raw`^[!-\-]+$`)!('--')).toBe(true);
    expect(echoMatcher(String.raw`^[\w.-]+$`)!('X-Frame-Options')).toBe(true); // trailing "-" is a literal
    expect(echoMatcher('^[-.]+$')!('X-Frame-Options')).toBe(false); // leading "-" is a literal
  });
});

describe('2. package metadata', () => {
  it('points to the GitHub repository', () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'));
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/williamsiilofofora/astro-apache-headers.git' });
    expect(pkg.homepage).toBe('https://github.com/williamsiilofofora/astro-apache-headers#readme');
    expect(pkg.bugs).toEqual({ url: 'https://github.com/williamsiilofofora/astro-apache-headers/issues' });
  });
});
