import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { astroNodeProblem, buildFixture, type FixtureBuild } from '../helpers/fixture.js';

/** Independent oracle: the regex approach of the original postbuild script. */
function inlineScriptHashes(dir: string): Set<string> {
  const out = new Set<string>();
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.html')) {
        const html = readFileSync(p, 'utf8');
        for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
          if (/type="application\/ld\+json"/.test(m[1]!) || m[2] === '') continue;
          out.add(`'sha256-${createHash('sha256').update(m[2]!).digest('base64')}'`);
        }
      }
    }
  };
  walk(dir);
  return out;
}

function cspOf(htaccess: string): string {
  const m = /^\s*Header always set Content-Security-Policy "([^"]*)"\s*$/m.exec(htaccess);
  if (!m) throw new Error('no CSP line');
  return m[1]!.replace(/%%/g, '%');
}

// One clear failure when the installed Node cannot run the test site's Astro version.
it('Node can run the Astro version of the test site', () => {
  const problem = astroNodeProblem();
  if (problem) throw new Error(problem);
});

describe('Astro integration on the fixture site', () => {
  let b: FixtureBuild;
  beforeAll(() => {
    const problem = astroNodeProblem();
    if (problem) throw new Error(problem);
    b = buildFixture();
  });

  it('builds successfully', () => {
    expect(b.status, b.output).toBe(0);
    expect(b.output).toMatch(/\[astro-apache-headers\] wrote \.htaccess \(appended\) and _astro\/\.htaccess — 3 page\(s\), 4 inline script hash\(es\)/);
  });

  it('keeps the hand-written rules from public/.htaccess and appends the block', () => {
    const ht = readFileSync(join(b.outDir, '.htaccess'), 'utf8');
    expect(ht.startsWith('# Site rules written by hand')).toBe(true);
    expect(ht).toContain('ErrorDocument 404 /404.html');
    expect(ht.trimEnd().endsWith('# END astro-apache-headers')).toBe(true);
  });

  it('allows exactly the inline scripts of the built pages', () => {
    const csp = cspOf(readFileSync(join(b.outDir, '.htaccess'), 'utf8'));
    const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '))!;
    const inPolicy = new Set(scriptSrc.split(' ').filter((t) => t.startsWith("'sha256-")));
    expect(inPolicy).toEqual(inlineScriptHashes(b.outDir));
    expect(inPolicy.size).toBe(4);
    expect(scriptSrc).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });

  it('marks /_astro/ as immutable', () => {
    expect(readFileSync(join(b.outDir, '_astro/.htaccess'), 'utf8')).toContain('Header set Cache-Control "public, max-age=31536000, immutable"');
  });
});

describe('Astro integration — failures stop the build', () => {
  beforeAll(() => {
    const problem = astroNodeProblem();
    if (problem) throw new Error(problem);
  });

  it("refuses 'unsafe-inline' in script-src", () => {
    const r = buildFixture({ csp: { directives: { 'script-src': "'self' 'unsafe-inline'" } } });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/csp-unsafe-inline/);
    expect(r.output).toMatch(/build stopped \(strict mode\)/);
    expect(readFileSync(join(r.outDir, '.htaccess'), 'utf8')).not.toMatch(/BEGIN astro-apache-headers/);
  });

  it('refuses an unquoted keyword', () => {
    const r = buildFixture({ csp: { directives: { 'img-src': 'self data:' } } });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/csp-unquoted-keyword/);
  });

  it('refuses invalid options before building', () => {
    const r = buildFixture({ frameOptions: 'ALLOW-FROM https://x' });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/frameOptions must be/);
  });

  it('only warns when strict is false', () => {
    const r = buildFixture({ strict: false, csp: { directives: { 'img-src': 'self' } } });
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(/csp-unquoted-keyword/);
  });
});

describe("Astro integration — Astro's own security.csp", () => {
  beforeAll(() => {
    const problem = astroNodeProblem();
    if (problem) throw new Error(problem);
  });

  it('warns that two policies would apply', () => {
    const r = buildFixture({}, { AAH_ASTRO_CSP: '1' });
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(/security\.csp is enabled too/);
    expect(r.output).toMatch(/csp-meta-tag/);
  });
});
