/**
 * Framework-independent entry point: scans a build output folder and writes
 * the .htaccess file(s). Used by the Astro integration and the CLI.
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { buildPolicy, checkPolicy, type Issue } from './csp.js';
import { scanDirectory } from './html.js';
import {
  checkHtaccess, detectEol, HtaccessError, mergeBlock, renderAssetsBlock, renderRootBlock, type HeaderLine,
} from './htaccess.js';
import { resolveOptions, type ApacheHeadersOptions, type ResolvedOptions } from './options.js';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export const VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
  } catch {
    return '0.0.0';
  }
})();

export interface GenerateInput {
  /** Build output directory (Astro's `dist`). */
  outDir: string;
  options?: ApacheHeadersOptions;
  /** Public URL of the site (Astro `site`), used to tell same-origin URLs from third-party ones. */
  site?: string | URL | undefined;
  /**
   * Path the build is served under (Astro `base`), used to resolve relative URLs in pages.
   * Default: the path of `site`, or `/`.
   */
  base?: string | undefined;
  /** Folder of hashed assets, relative to outDir (Astro `build.assets`). Default `_astro`. `false` to skip. */
  assetsDir?: string | false;
  /** Write the files. Default `true`; `false` only computes and checks. */
  write?: boolean;
  logger?: Logger;
}

export interface WrittenFile {
  path: string;
  content: string;
  mode: 'created' | 'replaced' | 'appended';
}

export interface GenerateResult {
  /** Header name used for the policy, if CSP is enabled. */
  cspHeader?: string;
  policy?: string;
  scriptHashes: string[];
  styleHashes: string[];
  pages: number;
  htaccess: WrittenFile;
  assetsHtaccess?: WrittenFile;
  issues: Issue[];
  written: boolean;
}

/** Thrown in strict mode when at least one check fails. Nothing has been written. */
export class ApacheHeadersError extends Error {
  override name = 'ApacheHeadersError';
  constructor(public readonly issues: Issue[]) {
    super(
      `astro-apache-headers: ${issues.length} problem(s) found, .htaccess not written:\n` +
        issues.map((i) => `✖ [${i.code}] ${i.message}`).join('\n'),
    );
  }
}

const REFERRER_POLICIES = new Set([
  'no-referrer', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin', 'same-origin',
  'strict-origin', 'strict-origin-when-cross-origin', 'unsafe-url',
]);
const COOP_VALUES = new Set(['same-origin', 'same-origin-allow-popups', 'unsafe-none', 'noopener-allow-popups']);

function toUrl(site: string | URL | undefined): URL | undefined {
  if (!site) return undefined;
  try { return new URL(String(site)); } catch { return undefined; }
}

/** Lists the headers to emit, and reports invalid values. */
export function headerLines(o: ResolvedOptions, policy: string | undefined, issues: Issue[]): HeaderLine[] {
  const err = (code: string, message: string) => issues.push({ level: 'error', code, message });
  const lines: HeaderLine[] = [];
  if (o.csp && policy !== undefined) {
    lines.push({ name: o.csp.reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', value: policy, always: true });
  }
  if (o.hsts) {
    const { maxAge, includeSubDomains, preload } = o.hsts;
    if (preload && (!includeSubDomains || maxAge < 31536000)) {
      err('hsts-preload', 'hsts.preload requires includeSubDomains: true and maxAge >= 31536000 (hstspreload.org requirements).');
    }
    lines.push({
      name: 'Strict-Transport-Security',
      value: [`max-age=${maxAge}`, includeSubDomains && 'includeSubDomains', preload && 'preload'].filter(Boolean).join('; '),
      always: true,
    });
  }
  if (o.frameOptions) lines.push({ name: 'X-Frame-Options', value: o.frameOptions, always: true });
  if (o.contentTypeOptions) lines.push({ name: 'X-Content-Type-Options', value: 'nosniff', always: true });
  if (o.referrerPolicy !== false) {
    const bad = o.referrerPolicy.split(',').map((s) => s.trim()).filter((s) => !REFERRER_POLICIES.has(s));
    if (bad.length) err('referrer-policy', `referrerPolicy: unknown value(s) ${bad.map((b) => JSON.stringify(b)).join(', ')}. Valid: ${[...REFERRER_POLICIES].join(', ')}.`);
    lines.push({ name: 'Referrer-Policy', value: o.referrerPolicy, always: true });
  }
  if (o.permissionsPolicy !== false && o.permissionsPolicy !== '') {
    lines.push({ name: 'Permissions-Policy', value: o.permissionsPolicy, always: true });
  }
  if (o.crossOriginOpenerPolicy !== false) {
    const token = o.crossOriginOpenerPolicy.split(';')[0]!.trim();
    if (!COOP_VALUES.has(token)) err('coop', `crossOriginOpenerPolicy: unknown value ${JSON.stringify(token)}. Valid: ${[...COOP_VALUES].join(', ')}.`);
    lines.push({ name: 'Cross-Origin-Opener-Policy', value: o.crossOriginOpenerPolicy, always: true });
  }
  for (const [name, value] of o.headers) {
    const dup = lines.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (dup) { err('header-duplicate', `headers['${name}'] duplicates a header already produced by another option; set that option instead.`); continue; }
    lines.push({ name, value, always: true });
  }
  return lines;
}

async function readIfExists(path: string): Promise<string | undefined> {
  return existsSync(path) ? readFile(path, 'utf8') : undefined;
}

const assetsIssue = (message: string): ApacheHeadersError =>
  new ApacheHeadersError([{ level: 'error', code: 'assets-dir', message }]);

/**
 * Resolves the hashed-assets folder and makes sure it is a real subfolder of outDir:
 * not outDir itself (its .htaccess would replace the root one), not outside it.
 */
export function resolveAssetsDir(outDir: string, assetsDir: string): string {
  const shown = JSON.stringify(assetsDir);
  if (typeof assetsDir !== 'string' || assetsDir.trim() === '') throw assetsIssue(`the assets folder must be a non-empty relative path (got ${shown}).`);
  if (isAbsolute(assetsDir) || /^[a-zA-Z]:/.test(assetsDir) || /^[\\/]/.test(assetsDir)) {
    throw assetsIssue(`the assets folder must be relative to the build output directory (got ${shown}).`);
  }
  const abs = resolve(outDir, assetsDir);
  const rel = relative(resolve(outDir), abs);
  if (rel === '') throw assetsIssue(`the assets folder ${shown} is the build output directory itself: its .htaccess would replace the main one.`);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw assetsIssue(`the assets folder ${shown} is outside the build output directory.`);
  if (existsSync(abs)) {
    const realOut = realpathSync(outDir);
    const realRel = relative(realOut, realpathSync(abs));
    if (realRel === '' || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      throw assetsIssue(`the assets folder ${shown} resolves (through a link) outside the build output directory.`);
    }
  }
  return abs;
}

/** Every .htaccess below outDir (root excluded), and every symbolic link met on the way. */
async function walkOutput(dir: string, root = dir, acc = { htaccess: [] as string[], links: [] as Array<{ path: string; isDir: boolean }> }) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) {
      let isDir = false;
      try { isDir = statSync(p).isDirectory(); } catch { /* broken link */ }
      acc.links.push({ path: p, isDir });
    } else if (e.isDirectory()) await walkOutput(p, root, acc);
    else if (e.isFile() && e.name === '.htaccess' && dir !== root) acc.htaccess.push(p);
  }
  acc.htaccess.sort();
  return acc;
}

/**
 * A file the generator writes must be a plain file of its own: writing through a symbolic
 * link, or into a file with another hard link, would change a file elsewhere.
 */
function assertWritableTarget(path: string, label: string): void {
  if (!existsSync(path) && !isDanglingLink(path)) return;
  const st = lstatSync(path);
  if (st.isSymbolicLink()) throw new ApacheHeadersError([{ level: 'error', code: 'htaccess-link', message: `${label} is a symbolic link: writing it would change another file. Replace it with a regular file.` }]);
  if (st.nlink > 1) throw new ApacheHeadersError([{ level: 'error', code: 'htaccess-link', message: `${label} has ${st.nlink} hard links: writing it would change the other copies too (is it the same file as another .htaccess?). Replace it with a regular file.` }]);
}

function isDanglingLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}

function resolveBase(base: string | undefined, site: URL | undefined): string {
  let b = base ?? site?.pathname ?? '/';
  if (!b.startsWith('/')) b = `/${b}`;
  return b.endsWith('/') ? b : `${b}/`;
}

export async function generateApacheHeaders(input: GenerateInput): Promise<GenerateResult> {
  const logger = input.logger ?? silentLogger;
  const o = resolveOptions(input.options);
  const outDir = input.outDir;
  if (!existsSync(outDir) || !statSync(outDir).isDirectory()) {
    throw new Error(`astro-apache-headers: build output directory not found: ${outDir}`);
  }
  const site = toUrl(input.site);
  const base = resolveBase(input.base, site);
  const issues: Issue[] = [];

  // 0. Where the assets .htaccess would go: validated before anything is read or written.
  const assetsDirOption = input.assetsDir === undefined ? '_astro' : input.assetsDir;
  const assetsPath = o.cache.immutableAssets && assetsDirOption !== false ? resolveAssetsDir(outDir, assetsDirOption) : undefined;

  // 1. Scan HTML and build the policy.
  const scan = await scanDirectory(outDir, o.csp ? o.csp.algorithm : 'sha256');
  if (scan.files.length === 0) issues.push({ level: 'warning', code: 'no-html', message: `no .html file found in ${outDir}.` });

  let policy: string | undefined;
  if (o.csp) {
    const built = buildPolicy(o.csp, scan);
    policy = built.policy;
    issues.push(...checkPolicy({ csp: o.csp, directives: built.directives, policy, scan, site, base }));
  }

  // 2. Root .htaccess.
  const headers = headerLines(o, policy, issues);
  const rootPath = join(outDir, '.htaccess');
  assertWritableTarget(rootPath, '.htaccess');
  const existingRoot = await readIfExists(rootPath);
  const eol = detectEol(existingRoot);
  let root: WrittenFile;
  try {
    const block = renderRootBlock({ headers, removePoweredBy: o.removePoweredBy, htmlCacheControl: o.cache.html, version: VERSION }, eol);
    root = { path: rootPath, ...mergeBlock(existingRoot, block) };
  } catch (e) {
    if (e instanceof HtaccessError) throw new ApacheHeadersError([{ level: 'error', code: 'htaccess', message: e.message }]);
    throw e;
  }
  const managed: HeaderLine[] = [...headers];
  if (o.removePoweredBy) managed.push({ name: 'X-Powered-By', value: false, always: true });
  if (o.cache.html !== false) managed.push({ name: 'Cache-Control', value: o.cache.html, always: false });
  const cspHeader = headers.find((h) => /^content-security-policy/i.test(h.name))?.name;
  // Generated block on the merged file; the user's own lines on the file they wrote (same line numbers).
  issues.push(...checkHtaccess(root.content, { cspHeader, policy, managed, scope: 'block' }));
  if (existingRoot !== undefined) issues.push(...checkHtaccess(existingRoot, { cspHeader, managed, scope: 'outside' }));

  // 3. Hashed assets folder.
  let assets: WrittenFile | undefined;
  const assetsDir = assetsDirOption === false ? '' : relative(outDir, assetsPath ?? outDir).split(sep).join('/');
  if (assetsPath) {
    const dir = assetsPath;
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      const p = join(dir, '.htaccess');
      assertWritableTarget(p, `${assetsDir}/.htaccess`);
      const existing = await readIfExists(p);
      try {
        assets = { path: p, ...mergeBlock(existing, renderAssetsBlock(VERSION, detectEol(existing))) };
      } catch (e) {
        if (e instanceof HtaccessError) throw new ApacheHeadersError([{ level: 'error', code: 'htaccess', message: `${assetsDir}/.htaccess: ${e.message}` }]);
        throw e;
      }
      const assetsCheck = { cspHeader, managed: [{ name: 'Cache-Control', value: '', always: false }], requireBlock: false, label: `${assetsDir}/.htaccess` };
      issues.push(...checkHtaccess(assets.content, { ...assetsCheck, scope: 'block' }));
      if (existing !== undefined) issues.push(...checkHtaccess(existing, { ...assetsCheck, scope: 'outside' }));
    } else {
      logger.info(`no ${assetsDir}/ folder in the build output: no immutable caching rule needed.`);
    }
  }

  // 4. Other .htaccess files copied from public/ into subfolders: they apply on top of the root one.
  //    The generator does not rewrite them, so markers there mean nothing: every line is checked.
  const walked = await walkOutput(outDir);
  for (const link of walked.links) {
    const label = relative(outDir, link.path).split(sep).join('/');
    if (link.path.endsWith(`${sep}.htaccess`)) {
      issues.push({ level: 'error', code: 'htaccess-link', message: `${label} is a symbolic link: its content cannot be verified. Replace it with a regular file.` });
    } else if (link.isDir) {
      issues.push({ level: 'error', code: 'linked-folder', message: `${label} is a symbolic link to a folder: its pages and .htaccess files are not scanned, so their scripts are not hashed and their headers not verified. Copy the files instead.` });
    } else if (/\.html?$/i.test(link.path)) {
      issues.push({ level: 'error', code: 'linked-file', message: `${label} is a symbolic link: this page is not scanned, so its inline scripts are not hashed. Copy the file instead.` });
    }
  }
  for (const p of walked.htaccess) {
    if (assets && p === assets.path) {
      // already checked above for Cache-Control; check the other managed headers as warnings
      issues.push(...checkHtaccess(await readFile(p, 'utf8'), { managed, requireBlock: false, conflictLevel: 'warning', label: `${assetsDir}/.htaccess`, scope: 'outside' }));
      continue;
    }
    const label = relative(outDir, p).split(sep).join('/');
    issues.push(...checkHtaccess(await readFile(p, 'utf8'), { cspHeader, managed, requireBlock: false, conflictLevel: 'warning', label, trustMarkers: false }));
  }

  // 5. Report, then write (or stop).
  const errors = issues.filter((i) => i.level === 'error');
  if (o.strict && errors.length > 0) throw new ApacheHeadersError(errors);
  for (const i of issues) logger.warn(`[${i.code}] ${i.message}`);

  const write = input.write ?? true;
  if (write) {
    await writeFile(root.path, root.content);
    if (assets) await writeFile(assets.path, assets.content);
  }
  const hashes = [...scan.scriptHashes.keys()];
  logger.info(
    `${write ? 'wrote' : 'computed'} .htaccess (${root.mode})` +
      (assets ? ` and ${assetsDir}/.htaccess` : '') +
      ` — ${scan.files.length} page(s)` +
      (o.csp ? `, ${o.csp.hashScripts ? hashes.length : 0} inline script hash(es) in the CSP${o.csp.reportOnly ? ' (report-only)' : ''}` : ', CSP disabled') +
      '.',
  );

  return {
    ...(cspHeader ? { cspHeader } : {}),
    ...(policy !== undefined ? { policy } : {}),
    scriptHashes: hashes,
    styleHashes: [...scan.styleHashes.keys()],
    pages: scan.files.length,
    htaccess: root,
    ...(assets ? { assetsHtaccess: assets } : {}),
    issues,
    written: write,
  };
}
