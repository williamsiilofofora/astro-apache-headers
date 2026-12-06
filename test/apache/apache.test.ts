/**
 * End-to-end: the fixture site built by Astro, served by a real Apache 2.4 with
 * AllowOverride All (like shared hosting), checked with HTTP requests and a real Chromium.
 *
 * Skipped when Apache is not installed (set APACHE_BIN / APACHE_MODULES to point to it).
 * Browser checks are skipped when Chromium cannot be launched (set CHROMIUM_PATH).
 * Set AAH_REQUIRE_APACHE=1 (and AAH_REQUIRE_BROWSER=1) to turn those skips into failures.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateApacheHeaders } from '../../src/generate.js';
import { APACHE_MAX_LINE_BYTES } from '../../src/htaccess.js';
import { apacheAvailable, startApache, type ApacheServer } from '../helpers/apache.js';
import { astroNodeProblem, buildFixture, type FixtureBuild } from '../helpers/fixture.js';

function cspFromHtaccess(dir: string): string {
  const m = /Header always set Content-Security-Policy "([^"]*)"/.exec(readFileSync(join(dir, '.htaccess'), 'utf8'));
  return m![1]!.replace(/%%/g, '%');
}

async function launchBrowser(): Promise<Browser | undefined> {
  try {
    return await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  } catch {
    return undefined;
  }
}

/** Opens a page and records every CSP violation, from page load on. */
async function openWithViolations(browser: Browser, url: string): Promise<{ page: Page; violations: () => Promise<string[]>; console: string[] }> {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    (window as unknown as { __violations: string[] }).__violations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __violations: string[] }).__violations.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  const page = await context.newPage();
  const consoleMessages: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleMessages.push(m.text()); });
  await page.goto(url, { waitUntil: 'load' });
  return { page, console: consoleMessages, violations: () => page.evaluate(() => (window as unknown as { __violations: string[] }).__violations) };
}

if (process.env.AAH_REQUIRE_APACHE === '1' && !apacheAvailable) {
  throw new Error('AAH_REQUIRE_APACHE=1 but no Apache 2.4 was found (set APACHE_BIN and APACHE_MODULES).');
}

describe.skipIf(!apacheAvailable)('real Apache 2.4 serving the fixture site', () => {
  let b: FixtureBuild;
  let apache: ApacheServer;
  let policy: string;

  beforeAll(async () => {
    const problem = astroNodeProblem();
    if (problem) throw new Error(problem);
    b = buildFixture();
    if (b.status !== 0) throw new Error(b.output);
    policy = cspFromHtaccess(b.outDir);
    // A page that an attacker managed to inject a script into, *after* the build.
    const index = readFileSync(join(b.outDir, 'index.html'), 'utf8');
    writeFileSync(join(b.outDir, 'injected.html'), index.replace('</body>', '<script>window.__evil = 1</script></body>'));
    // Simulate PHP on shared hosting, which adds X-Powered-By to every response.
    apache = await startApache(b.outDir, { serverConfig: 'Header set X-Powered-By "PHP/8.3.0"' });
  });
  afterAll(async () => { await apache?.stop(); });

  it('sends the CSP and every security header on HTML pages', async () => {
    const r = await fetch(`${apache.url}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toBe(policy);
    expect(r.headers.get('strict-transport-security')).toBe('max-age=31536000');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(r.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('x-powered-by')).toBeNull();
    expect(r.headers.get('cache-control')).toBe('no-cache');
  });

  it('applies the HTML rules to directory URLs served through DirectoryIndex', async () => {
    const r = await fetch(`${apache.url}/about/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(r.headers.get('content-security-policy')).toBe(policy);
  });

  it('caches /_astro/ files forever, overriding mod_expires', async () => {
    const asset = readdirSync(join(b.outDir, '_astro')).find((f) => f.endsWith('.css') || f.endsWith('.js'))!;
    const r = await fetch(`${apache.url}/_astro/${asset}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('protects error pages too (Header always)', async () => {
    const r = await fetch(`${apache.url}/does-not-exist/`);
    expect(r.status).toBe(404);
    expect(await r.text()).toContain('<h1>404</h1>');
    expect(r.headers.get('content-security-policy')).toBe(policy);
    expect(r.headers.get('x-frame-options')).toBe('DENY');
  });

  it('keeps the hand-written rules working (dotfiles denied)', async () => {
    expect((await fetch(`${apache.url}/.htaccess`)).status).toBe(403);
    expect((await fetch(`${apache.url}/_astro/.htaccess`)).status).toBe(403);
  });

  it('logs no configuration error', () => {
    expect(apache.errorLog()).not.toMatch(/Invalid command|Line too long|Unrecognized header format|\[core:alert\]/);
  });

  describe('in Chromium', () => {
    let browser: Browser | undefined;
    beforeAll(async () => {
      browser = await launchBrowser();
      if (!browser && process.env.AAH_REQUIRE_BROWSER === '1') throw new Error('AAH_REQUIRE_BROWSER=1 but Chromium could not be launched (set CHROMIUM_PATH).');
    });
    afterAll(async () => { await browser?.close(); });

    it('runs every inline and bundled script without a single CSP violation', async (ctx) => {
      if (!browser) return ctx.skip();
      const { page, violations, console } = await openWithViolations(browser, `${apache.url}/`);
      await expect.poll(() => page.textContent('#processed')).toBe('processed-ok');
      expect(await page.textContent('#home-inline')).toBe('home-inline-ok');
      expect(await page.getAttribute('html', 'data-theme')).toBe('dark');
      expect(await violations()).toEqual([]);
      expect(console.filter((m) => /Content Security Policy/i.test(m))).toEqual([]);
    });

    it('keeps working across ClientRouter navigations (site-wide hashes)', async (ctx) => {
      if (!browser) return ctx.skip();
      const { page, violations } = await openWithViolations(browser, `${apache.url}/`);
      await page.evaluate(() => { (window as unknown as { __sameDocument: boolean }).__sameDocument = true; });
      await page.click('#to-about');
      await expect.poll(() => page.textContent('#about-inline').catch(() => null)).toBe('about-inline-ok');
      expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
      expect(await violations()).toEqual([]);
    });

    it('blocks a script injected after the build', async (ctx) => {
      if (!browser) return ctx.skip();
      const { page, violations } = await openWithViolations(browser, `${apache.url}/injected.html`);
      await expect.poll(violations).toEqual(expect.arrayContaining([expect.stringMatching(/^script-src(-elem)? inline$/)]));
      expect(await page.evaluate(() => (window as unknown as { __evil?: number }).__evil)).toBeUndefined();
      // the legitimate scripts still run
      expect(await page.textContent('#home-inline')).toBe('home-inline-ok');
    });
  });
});

describe.skipIf(!apacheAvailable)('real Apache 2.4 — quoting and limits', () => {
  it('serves a policy containing % and quotes exactly as computed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aah-pct-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><script>a()</script>');
    const r = await generateApacheHeaders({
      outDir: dir,
      options: {
        csp: { directives: { 'img-src': "'self' https://img.example.com/a%20b/", 'report-uri': '/csp?x=100%25' } },
        permissionsPolicy: { geolocation: ["'self'", 'https://maps.example.com'] },
      },
    });
    const apache = await startApache(dir);
    try {
      const res = await fetch(`${apache.url}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-security-policy')).toBe(r.policy);
      expect(res.headers.get('content-security-policy')).toContain('a%20b/');
      expect(res.headers.get('permissions-policy')).toBe('geolocation=(self "https://maps.example.com")');
    } finally {
      await apache.stop();
    }
  });

  it('an unset after the generated block really removes the CSP in Apache (why the build refuses it)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aah-unset-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const r = await generateApacheHeaders({ outDir: dir });
    const apache = await startApache(dir);
    try {
      expect((await fetch(`${apache.url}/`)).headers.get('content-security-policy')).toBe(r.policy);
      writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header always unset Content-Security-Policy\n`);
      expect((await fetch(`${apache.url}/`)).headers.get('content-security-policy')).toBeNull();
      // and the generator refuses this file on the next build, leaving it as it is
      const before = readFileSync(join(dir, '.htaccess'), 'utf8');
      await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-csp-conflict/);
      expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe(before);
    } finally {
      await apache.stop();
    }
  });

  describe('0.1.2: every way found to lose the CSP is real in Apache, and refused by the build', () => {
    async function setup() {
      const dir = mkdtempSync(join(tmpdir(), 'aah-scope-'));
      mkdirSync(join(dir, 'docs'));
      writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title>');
      writeFileSync(join(dir, 'docs', 'index.html'), '<!doctype html><title>x</title>');
      const r = await generateApacheHeaders({ outDir: dir });
      const apache = await startApache(dir);
      const csp = async (u: string) => (await fetch(`${apache.url}${u}`)).headers.get('content-security-policy');
      return { dir, r, apache, csp };
    }

    it('with the block at top level, / and /docs/ both receive exactly the computed policy', async () => {
      const { r, apache, csp } = await setup();
      try {
        expect(await csp('/')).toBe(r.policy);
        expect(await csp('/docs/')).toBe(r.policy);
      } finally { await apache.stop(); }
    });

    it('A1 "Header always unset Content-Security-Policy:" (trailing colon) removes the CSP; the build refuses it', async () => {
      const { dir, r, apache, csp } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header always unset Content-Security-Policy:\n`);
        expect(await csp('/')).toBeNull();
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-csp-conflict/);
      } finally { await apache.stop(); }
    });

    it('A2 an unset between markers in docs/.htaccess removes the CSP there; the build refuses it', async () => {
      const { dir, apache, csp } = await setup();
      try {
        writeFileSync(join(dir, 'docs', '.htaccess'), '# BEGIN astro-apache-headers\nHeader always unset Content-Security-Policy\n# END astro-apache-headers\n');
        expect(await csp('/docs/')).toBeNull();
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-csp-conflict/);
      } finally { await apache.stop(); }
    });

    it('0.1.3 "Header echo" adds the value sent by the client next to the generated headers; the build refuses it', async () => {
      const { dir, r, apache } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header echo ^X-Frame-Options$\nHeader echo ^Content-Security-Policy$\n`);
        const res = await fetch(`${apache.url}/`, { headers: { 'X-Frame-Options': 'ALLOWALL', 'Content-Security-Policy': 'script-src *' } });
        expect(res.headers.get('x-frame-options')).toBe('DENY, ALLOWALL');
        expect(res.headers.get('content-security-policy')).toBe(`${r.policy}, script-src *`);
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-csp-conflict[\s\S]*htaccess-header-conflict|htaccess-header-conflict[\s\S]*htaccess-csp-conflict/);
      } finally { await apache.stop(); }
    });

    it('0.1.4 a POSIX class in "Header echo" copies X-Frame-Options in Apache; the build reports it as unverifiable', async () => {
      const { dir, r, apache } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header echo ^[[:alpha:]-]+$\n`);
        const res = await fetch(`${apache.url}/`, { headers: { 'X-Frame-Options': 'ALLOWALL' } });
        expect(res.headers.get('x-frame-options')).toBe('DENY, ALLOWALL');
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-unverifiable/);
      } finally { await apache.stop(); }
    });

    it('0.1.5 a negated class "[^x]" in "Header echo" copies X-Frame-Options in Apache; the build reports it as unverifiable', async () => {
      const { dir, r, apache } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header echo ^[^x]-Frame-Options$\n`);
        const res = await fetch(`${apache.url}/`, { headers: { 'X-Frame-Options': 'ALLOWALL' } });
        expect(res.headers.get('x-frame-options')).toBe('DENY, ALLOWALL');
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-unverifiable/);
      } finally { await apache.stop(); }
    });

    it('0.1.6 a range bound such as "[0-\\w]" in "Header echo" makes Apache answer 500; the build reports it as unverifiable', async () => {
      const { dir, r, apache } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `${r.htaccess.content}Header echo ^[0-\\w]$\n`);
        expect((await fetch(`${apache.url}/`)).status).toBe(500);
        expect(apache.errorLog()).toMatch(/Header echo regex could not be compiled/);
        await expect(generateApacheHeaders({ outDir: dir, write: false })).rejects.toThrow(/htaccess-unverifiable/);
      } finally { await apache.stop(); }
    });

    it('A3 the block inside <Files "about.html"> leaves / and /docs/ without CSP; the build refuses it', async () => {
      const { dir, r, apache, csp } = await setup();
      try {
        writeFileSync(join(dir, '.htaccess'), `<Files "about.html">\n${r.htaccess.content}</Files>\n`);
        expect(await csp('/')).toBeNull();
        expect(await csp('/docs/')).toBeNull();
        const before = readFileSync(join(dir, '.htaccess'), 'utf8');
        await expect(generateApacheHeaders({ outDir: dir })).rejects.toThrow(/htaccess-block-scope/);
        expect(readFileSync(join(dir, '.htaccess'), 'utf8')).toBe(before);
      } finally { await apache.stop(); }
    });
  });

  it(`accepts a ${APACHE_MAX_LINE_BYTES}-byte line and fails one byte later (limit used by the checks)`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aah-len-'));
    writeFileSync(join(dir, 'index.html'), 'ok');
    const apache = await startApache(dir);
    try {
      const pre = 'Header always set X-Long "';
      const line = (n: number) => pre + 'a'.repeat(n - pre.length - 1) + '"\n';
      writeFileSync(join(dir, '.htaccess'), line(APACHE_MAX_LINE_BYTES));
      expect((await fetch(`${apache.url}/`)).status).toBe(200);
      writeFileSync(join(dir, '.htaccess'), line(APACHE_MAX_LINE_BYTES + 1));
      expect((await fetch(`${apache.url}/`)).status).toBe(500);
      expect(apache.errorLog()).toMatch(/Line too long/);
    } finally {
      await apache.stop();
    }
  });
});
