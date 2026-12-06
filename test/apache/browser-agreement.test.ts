/**
 * Does the validator agree with a real browser?
 * For each case: the page is generated with strict: false (so the .htaccess is written even
 * when the validator reports an error), served by a real Apache, loaded in Chromium.
 * The test compares the validator's verdict with what Chromium actually blocks.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateApacheHeaders } from '../../src/generate.js';
import type { ApacheHeadersOptions } from '../../src/options.js';
import { apacheAvailable, startApache, type ApacheServer } from '../helpers/apache.js';

const H = (t: string) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;
const APP_JS = 'window.__app = 1;';

interface Outcome { errors: string[]; warnings: string[]; violations: string[]; probe: unknown }

let browser: Browser | undefined;
const servers: ApacheServer[] = [];

/**
 * Builds a one-page site, generates its .htaccess, serves it with Apache and loads it.
 * `options` may depend on the origin (port chosen when Apache starts).
 */
async function serve(html: string, options: (origin: string) => ApacheHeadersOptions, probe: string): Promise<Outcome> {
  const dir = mkdtempSync(join(tmpdir(), 'aah-agree-'));
  writeFileSync(join(dir, 'index.html'), html);
  writeFileSync(join(dir, 'app.js'), APP_JS);
  mkdirSync(join(dir, 'a'));
  writeFileSync(join(dir, 'a', 'b.js'), APP_JS);
  writeFileSync(join(dir, 'a%2Fb.js'), APP_JS);
  const apache = await startApache(dir);
  servers.push(apache);
  const origin = apache.url;
  const r = await generateApacheHeaders({ outDir: dir, site: origin, options: { strict: false, hsts: false, ...options(origin), csp: { ...(options(origin).csp || {}), directives: { 'upgrade-insecure-requests': false, ...((options(origin).csp || {}) as { directives?: object }).directives } } } });
  const context = await browser!.newContext();
  await context.addInitScript(() => {
    (window as unknown as { __v: string[] }).__v = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __v: string[] }).__v.push(e.effectiveDirective));
  });
  const page = await context.newPage();
  const consoleCsp: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) consoleCsp.push(m.text()); });
  await page.goto(`${origin}/`, { waitUntil: 'load' });
  await page.waitForTimeout(150);
  const violations = await page.evaluate(() => (window as unknown as { __v?: string[] }).__v ?? []).catch(() => [] as string[]);
  const value = await page.evaluate(probe).catch(() => 'probe-failed');
  await context.close();
  return {
    errors: r.issues.filter((i) => i.level === 'error').map((i) => i.code),
    warnings: r.issues.filter((i) => i.level === 'warning').map((i) => i.code),
    violations: violations.length ? violations : consoleCsp.map(() => 'console'),
    probe: value,
  };
}

const doc = (head: string, body = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;

describe.skipIf(!apacheAvailable)('validator verdicts match Chromium (served by real Apache)', () => {
  beforeAll(async () => {
    try { browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}); } catch { browser = undefined; }
    if (!browser && process.env.AAH_REQUIRE_BROWSER === '1') throw new Error('AAH_REQUIRE_BROWSER=1 but Chromium could not be launched (set CHROMIUM_PATH).');
  });
  afterAll(async () => { await browser?.close(); for (const s of servers) await s.stop(); });

  it('B2 sandbox without allow-scripts: validator error, and the script does not run', async (ctx) => {
    if (!browser) return ctx.skip();
    const o = await serve(doc('<script>document.title = "ran"</script>'), () => ({ csp: { directives: { sandbox: true } } }), 'document.title');
    expect(o.errors).toContain('csp-sandbox-scripts');
    expect(o.probe).toBe('t');
    const ok = await serve(doc('<script>document.title = "ran"</script>'), () => ({ csp: { directives: { sandbox: 'allow-scripts' } } }), 'document.title');
    expect(ok.errors).toEqual([]);
    expect(ok.probe).toBe('ran');
  });

  it('B1 <style> with another style\'s hash: validator error, and Chromium blocks it', async (ctx) => {
    if (!browser) return ctx.skip();
    const html = doc('<style>h1{color:rgb(255, 0, 0)}</style>', '<h1>x</h1>');
    const probe = 'getComputedStyle(document.querySelector("h1")).color';
    const bad = await serve(html, () => ({ csp: { directives: { 'style-src': `'self' ${H('p{}')}` } } }), probe);
    expect(bad.errors).toContain('csp-inline-style-blocked');
    expect(bad.probe).not.toBe('rgb(255, 0, 0)');
    expect(bad.violations.length).toBeGreaterThan(0);
    const good = await serve(html, () => ({ csp: { directives: { 'style-src': `'self' ${H('h1{color:rgb(255, 0, 0)}')}` } } }), probe);
    expect(good.errors).toEqual([]);
    expect(good.probe).toBe('rgb(255, 0, 0)');
  });

  it("B7 'unsafe-hashes': validator accepts exactly what Chromium applies", async (ctx) => {
    if (!browser) return ctx.skip();
    const probe = 'getComputedStyle(document.querySelector("p")).color';
    const pol = () => ({ csp: { directives: { 'style-src-attr': `'unsafe-hashes' ${H('color: rgb(255, 0, 0)')}` } } });
    const good = await serve(doc('', '<p style="color: rgb(255, 0, 0)">x</p>'), pol, probe);
    expect(good.errors).toEqual([]);
    expect(good.probe).toBe('rgb(255, 0, 0)');
    expect(good.violations).toEqual([]);
    const bad = await serve(doc('', '<p style="color: rgb(0, 0, 255)">x</p>'), pol, probe);
    expect(bad.errors).toContain('csp-style-attributes');
    expect(bad.probe).not.toBe('rgb(0, 0, 255)');
  });

  it('B6 %2F: CSP3 blocks it but Chromium allows it, so the validator warns (and blocks a truly different path)', async (ctx) => {
    if (!browser) return ctx.skip();
    const pol = (origin: string) => ({ csp: { directives: { 'script-src': `${origin}/a/b.js` } } });
    const enc = await serve(doc('<script src="/a%2Fb.js"></script>'), pol, 'window.__app');
    expect(enc.errors).toEqual([]);
    expect(enc.warnings).toContain('csp-path-encoding');
    expect(enc.violations).toEqual([]); // Chromium 158 decodes the whole path: no CSP violation
    const other = await serve(doc('<script src="/app.js"></script>'), pol, 'window.__app');
    expect(other.errors).toContain('csp-blocked-script');
    expect(other.violations).toContain('script-src-elem');
    const good = await serve(doc('<script src="/a/b.js"></script>'), pol, 'window.__app');
    expect(good.errors).toEqual([]);
    expect(good.probe).toBe(1);
  });

  it("B4 'strict-dynamic': a <script src> in the HTML is blocked (validator error)", async (ctx) => {
    if (!browser) return ctx.skip();
    const o = await serve(doc('<script src="/app.js"></script>'), () => ({ csp: { directives: { 'script-src': "'self' 'strict-dynamic'" } } }), 'window.__app');
    expect(o.errors).toContain('csp-blocked-script');
    expect(o.probe).toBeUndefined();
    expect(o.violations).toContain('script-src-elem');
  });

  it('B4 integrity: what Chromium does with an external script allowed only by its SRI hash', async (ctx) => {
    if (!browser) return ctx.skip();
    const sri = `sha256-${createHash('sha256').update(APP_JS).digest('base64')}`;
    const o = await serve(doc(`<script src="/app.js" integrity="${sri}"></script>`), () => ({ csp: { directives: { 'script-src': `'${sri}'` } } }), 'window.__app');
    // The validator never calls this an error, but warns that support varies between browsers.
    expect(o.errors).toEqual([]);
    expect(o.warnings).toContain('csp-integrity-only');
    // Chromium implements CSP3 hashes for external scripts:
    expect(o.probe).toBe(1);
  });

  it('0.1.3 integrity with two hashes: Chromium needs both in the policy, and so does the validator', async (ctx) => {
    if (!browser) return ctx.skip();
    const s256 = `sha256-${createHash('sha256').update(APP_JS).digest('base64')}`;
    const s384 = `sha384-${createHash('sha384').update(APP_JS).digest('base64')}`;
    const html = doc(`<script src="/app.js" integrity="${s256} ${s384}"></script>`);
    const one = await serve(html, () => ({ csp: { directives: { 'script-src': `'${s256}'` } } }), 'window.__app');
    expect(one.errors).toContain('csp-blocked-script');
    expect(one.probe).toBeUndefined();
    const both = await serve(html, () => ({ csp: { directives: { 'script-src': `'${s256}' '${s384}'` } } }), 'window.__app');
    expect(both.errors).toEqual([]);
    expect(both.probe).toBe(1);
  });

  it("0.1.3 speculation rules: allowed by 'inline-speculation-rules' in Chromium and in the validator", async (ctx) => {
    if (!browser) return ctx.skip();
    const html = doc('<script type="speculationrules">{"prefetch":[{"source":"list","urls":["/app.js"]}]}</script>');
    const ok = await serve(html, () => ({ csp: { hashScripts: false, directives: { 'script-src': "'self' 'inline-speculation-rules'" } } }), '1');
    expect(ok.errors).toEqual([]);
    expect(ok.violations).toEqual([]);
    const ko = await serve(html, () => ({ csp: { hashScripts: false, directives: { 'script-src': "'self'" } } }), '1');
    expect(ko.errors).toContain('csp-inline-script-blocked');
    expect(ko.violations.length).toBeGreaterThan(0);
  });

  it('B5 <base> refused by base-uri: validator reports it, Chromium ignores it and loads from the page origin', async (ctx) => {
    if (!browser) return ctx.skip();
    const o = await serve(doc('<base href="https://cdn.example/"><script src="app.js"></script>'), () => ({}), 'window.__app');
    expect(o.errors).toEqual(['csp-blocked-base']);
    expect(o.probe).toBe(1);
    expect(o.violations).toContain('base-uri');
  });

  it('B3 hashScripts: false — manual hash runs, missing hash is reported and blocked', async (ctx) => {
    if (!browser) return ctx.skip();
    const html = doc('<script>window.__inline = 1</script>');
    const good = await serve(html, () => ({ csp: { hashScripts: false, directives: { 'script-src': `'self' ${H('window.__inline = 1')}` } } }), 'window.__inline');
    expect(good.errors).toEqual([]);
    expect(good.probe).toBe(1);
    const bad = await serve(html, () => ({ csp: { hashScripts: false } }), 'window.__inline');
    expect(bad.errors).toContain('csp-inline-script-blocked');
    expect(bad.probe).toBeUndefined();
  });
});
