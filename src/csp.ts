/**
 * Building and checking the Content-Security-Policy.
 */
import type { ResolvedCspOptions } from './options.js';
import { hashSource, type HtmlScan, type Item, type Location } from './html.js';

export type Directives = Map<string, string[] | true>;

export interface Issue {
  level: 'error' | 'warning';
  code: string;
  message: string;
}

/** Directives defined by CSP Level 3 and related specs (used to catch typos). */
export const KNOWN_DIRECTIVES = new Set([
  'base-uri', 'block-all-mixed-content', 'child-src', 'connect-src', 'default-src', 'fenced-frame-src',
  'font-src', 'form-action', 'frame-ancestors', 'frame-src', 'img-src', 'manifest-src', 'media-src',
  'object-src', 'prefetch-src', 'report-to', 'report-uri', 'require-trusted-types-for', 'sandbox',
  'script-src', 'script-src-attr', 'script-src-elem', 'style-src', 'style-src-attr', 'style-src-elem',
  'trusted-types', 'upgrade-insecure-requests', 'webrtc', 'worker-src',
]);

/** Directives whose value is not a source list. */
const NON_SOURCE_LIST = new Set([
  'sandbox', 'report-uri', 'report-to', 'trusted-types', 'require-trusted-types-for', 'webrtc',
  'upgrade-insecure-requests', 'block-all-mixed-content',
]);
const VALUELESS = new Set(['upgrade-insecure-requests', 'block-all-mixed-content']);
const DEPRECATED: Record<string, string> = {
  'block-all-mixed-content': 'it is deprecated; use upgrade-insecure-requests',
  'prefetch-src': 'it is deprecated and ignored by browsers',
};

const KEYWORDS = [
  'self', 'none', 'unsafe-inline', 'unsafe-eval', 'strict-dynamic', 'unsafe-hashes', 'report-sample',
  'wasm-unsafe-eval', 'unsafe-allow-redirects', 'inline-speculation-rules', 'trusted-types-eval',
  'report-sha256', 'report-sha384', 'report-sha512',
];
const QUOTED_KEYWORDS = new Set(KEYWORDS.map((k) => `'${k}'`));
const HASH_RE = /^'(sha256|sha384|sha512)-[A-Za-z0-9+/_-]+={0,2}'$/i;
const NONCE_RE = /^'nonce-[A-Za-z0-9+/_-]+={0,2}'$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:$/i;
const HOST_RE = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d+|\*))?(\/[^\s;,]*)?$/i;

/** Where inline script/style hashes must go: the `-elem` directive if present, else the base one. */
export function hashTarget(directives: Directives, kind: 'script' | 'style'): string {
  return directives.has(`${kind}-src-elem`) ? `${kind}-src-elem` : `${kind}-src`;
}

/**
 * Effective source list, following the CSP fallback chain:
 * elements: `<kind>-src-elem` → `<kind>-src` → `default-src`;
 * attributes (`style="…"`, `onclick="…"`): `<kind>-src-attr` → `<kind>-src` → `default-src`.
 */
export function effectiveSources(directives: Directives, kind: 'script' | 'style', target: 'elem' | 'attr' = 'elem'): { name: string; sources: string[] } | undefined {
  for (const name of [`${kind}-src-${target}`, `${kind}-src`, 'default-src']) {
    const v = directives.get(name);
    if (v !== undefined) return { name, sources: v === true ? [] : v };
  }
  return undefined;
}

/**
 * Adds hashes to the directives. When the target directive does not exist, it is created
 * from `default-src` so that the fallback behaviour is preserved.
 */
export function addHashes(directives: Directives, kind: 'script' | 'style', hashes: Iterable<string>): void {
  const list = [...hashes];
  if (list.length === 0) return;
  const target = hashTarget(directives, kind);
  let current = directives.get(target);
  if (current === undefined) {
    const fallback = directives.get('default-src');
    current = fallback === undefined || fallback === true ? [] : [...fallback];
  }
  // 'none' is kept on purpose: combined with hashes it is ignored, and the checks report it.
  const sources = current === true ? [] : [...current];
  for (const h of list) if (!sources.includes(h)) sources.push(h);
  directives.set(target, sources);
}

export function serialisePolicy(directives: Directives): string {
  return [...directives].map(([name, v]) => (v === true || v.length === 0 ? name : `${name} ${v.join(' ')}`)).join('; ');
}

/** Parses a serialised policy back into directives (first occurrence wins, like browsers). */
export function parsePolicy(policy: string): Directives {
  const out: Directives = new Map();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0]!.toLowerCase();
    if (out.has(name)) continue;
    out.set(name, tokens.length === 1 && VALUELESS.has(name) ? true : tokens.slice(1));
  }
  return out;
}

/** Builds the policy from resolved options and the HTML scan. */
export function buildPolicy(csp: ResolvedCspOptions, scan: HtmlScan): { directives: Directives; policy: string } {
  const directives: Directives = new Map([...csp.directives].map(([k, v]) => [k, v === true ? true : [...v]]));
  if (csp.hashScripts) addHashes(directives, 'script', scan.scriptHashes.keys());
  if (csp.hashStyles) addHashes(directives, 'style', scan.styleHashes.keys());
  return { directives, policy: serialisePolicy(directives) };
}

// ---------------------------------------------------------------------------
// Values of directives that are not source lists
// ---------------------------------------------------------------------------

/** Directives that are meaningless without a value, and what they need. */
const REQUIRES_VALUE: Record<string, string> = {
  'require-trusted-types-for': "it needs 'script', otherwise the Trusted Types protection is not enabled.",
  'report-to': 'it needs the name of a reporting endpoint (declared in a Reporting-Endpoints header).',
  'report-uri': 'it needs at least one URL to send reports to.',
  webrtc: "it needs 'allow' or 'block'.",
};

const SANDBOX_FLAGS = new Set([
  'allow-downloads', 'allow-forms', 'allow-modals', 'allow-orientation-lock', 'allow-pointer-lock', 'allow-popups',
  'allow-popups-to-escape-sandbox', 'allow-presentation', 'allow-same-origin', 'allow-scripts',
  'allow-storage-access-by-user-activation', 'allow-top-navigation', 'allow-top-navigation-by-user-activation',
  'allow-top-navigation-to-custom-protocols',
]);

/** Returns why the value of a non-source-list directive is invalid, or undefined. */
function invalidValueMessage(name: string, value: string[]): string | undefined {
  const lower = value.map((t) => t.toLowerCase());
  switch (name) {
    case 'require-trusted-types-for':
      return lower.length === 1 && lower[0] === "'script'" ? undefined
        : `the only valid value is 'script' (with single quotes); got ${value.join(' ')}.`;
    case 'sandbox': {
      const bad = value.filter((t) => !SANDBOX_FLAGS.has(t.toLowerCase()));
      return bad.length ? `unknown sandbox flag(s) ${bad.join(', ')}. Valid flags: ${[...SANDBOX_FLAGS].join(', ')}.` : undefined;
    }
    case 'webrtc':
      return lower.length === 1 && (lower[0] === "'allow'" || lower[0] === "'block'") ? undefined
        : `the value must be 'allow' or 'block' (with single quotes); got ${value.join(' ')}.`;
    case 'trusted-types': {
      const bad = value.filter((t) => !/^('none'|'allow-duplicates'|\*|[A-Za-z0-9\-#=_/@.%]+)$/i.test(t));
      return bad.length ? `invalid policy name(s) ${bad.join(', ')}.` : undefined;
    }
    case 'report-uri': {
      // URI references: absolute or relative (/csp-report). Resolved against a dummy base.
      const bad = value.filter((t) => { try { new URL(t, 'https://site.invalid/'); return false; } catch { return true; } });
      return bad.length ? `${bad.map((b) => JSON.stringify(b)).join(', ')} ${bad.length > 1 ? 'are not valid URLs' : 'is not a valid URL'}; reports could not be sent.` : undefined;
    }
    case 'report-to':
      if (value.length !== 1) return `expects a single reporting endpoint name; got ${value.length}.`;
      return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value[0]!) ? undefined
        : `${JSON.stringify(value[0])} is not a valid endpoint name (letters, digits and - _ . ! # $ % & ' * + ^ \` | ~ only).`;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Inline content matching (CSP3 "does element match source list for type and source")
// ---------------------------------------------------------------------------

const ALGORITHMS = ['sha256', 'sha384', 'sha512'] as const;

/** Canonical form of a hash source: algorithm in lower case, base64url mapped to base64. */
function canonicalHash(source: string): string | undefined {
  const m = /^'(sha256|sha384|sha512)-([A-Za-z0-9+/_-]+={0,2})'$/i.exec(source);
  return m ? `'${m[1]!.toLowerCase()}-${m[2]!.replace(/-/g, '+').replace(/_/g, '/')}'` : undefined;
}

function listedHashes(sources: string[]): Set<string> {
  return new Set(sources.map(canonicalHash).filter((h): h is string => h !== undefined));
}

function textHashes(text: string): string[] {
  return ALGORITHMS.map((a) => hashSource(text, a));
}

/** Inline-allowing keywords are ignored as soon as a hash or a nonce is present (and, for scripts, with 'strict-dynamic'). */
function unsafeInlineEffective(sources: string[], kind: 'script' | 'style'): boolean {
  const lower = sources.map((s) => s.toLowerCase());
  if (!lower.includes("'unsafe-inline'")) return false;
  if (sources.some((s) => HASH_RE.test(s) || NONCE_RE.test(s))) return false;
  return !(kind === 'script' && lower.includes("'strict-dynamic'"));
}

/** Is an inline <script>/<style> element allowed? (nonce, hash in any algorithm, or effective 'unsafe-inline') */
export function inlineElementAllowed(item: Item, sources: string[], kind: 'script' | 'style'): boolean {
  if (item.nonce && sources.includes(`'nonce-${item.nonce}'`)) return true;
  // 'inline-speculation-rules' allows inline speculation rules, and nothing else.
  if (kind === 'script' && item.type === 'speculationrules' && sources.some((s) => s.toLowerCase() === "'inline-speculation-rules'")) return true;
  const listed = listedHashes(sources);
  if (textHashes(item.text ?? '').some((h) => listed.has(h))) return true;
  return unsafeInlineEffective(sources, kind);
}

/** Is an attribute (style="…", onclick="…") allowed? Hashes count only with 'unsafe-hashes'; nonces never. */
export function attributeAllowed(value: string, sources: string[], kind: 'script' | 'style'): boolean {
  const lower = sources.map((s) => s.toLowerCase());
  if (lower.includes("'unsafe-hashes'")) {
    const listed = listedHashes(sources);
    if (textHashes(value).some((h) => listed.has(h))) return true;
  }
  return unsafeInlineEffective(sources, kind);
}

function fmtLocations(list: Location[], max = 5): string {
  const shown = list.slice(0, max).map((l) => `  - ${l.file}: ${l.detail}`);
  if (list.length > max) shown.push(`  - … and ${list.length - max} more`);
  return shown.join('\n');
}

// ---------------------------------------------------------------------------
// Source matching (simplified CSP Level 3 "does url match source list")
// ---------------------------------------------------------------------------

function defaultPort(scheme: string): string {
  return scheme === 'https:' || scheme === 'wss:' ? '443' : scheme === 'http:' || scheme === 'ws:' ? '80' : '';
}

function decodeSegment(p: string): string {
  try { return decodeURIComponent(p); } catch { return p; }
}

/**
 * Path matching. `spec` follows CSP3 "path-part matching": split on "/" first, then
 * percent-decode each segment, so "/a%2Fb.js" (one segment) does not match "/a/b.js".
 * `decoded` decodes the whole path first, which is what Chromium does (checked with
 * Chromium 158): there "/a%2Fb.js" matches "/a/b.js".
 */
export type PathMode = 'spec' | 'decoded';
export function pathMatches(sourcePath: string, urlPath: string, mode: PathMode = 'spec'): boolean {
  if (mode === 'decoded') {
    const p = decodeSegment(urlPath);
    const want = decodeSegment(sourcePath);
    return want.endsWith('/') ? p.startsWith(want) : p === want;
  }
  const exact = !sourcePath.endsWith('/');
  const src = sourcePath.split('/');
  const url = urlPath.split('/');
  if (!exact) src.pop();
  if (src.length > url.length) return false;
  for (let i = 0; i < src.length; i++) {
    if (decodeSegment(src[i]!) !== decodeSegment(url[i]!)) return false;
  }
  return !exact || src.length === url.length;
}

/**
 * Does `url` match the source list, for a document served from `self`?
 * Schemes and hosts are compared case-insensitively, paths case-sensitively (as in CSP Level 3).
 */
export function urlMatchesSources(url: URL, sources: string[], self: URL | undefined, mode: PathMode = 'spec'): boolean {
  const lowerAll = sources.map((s) => s.toLowerCase());
  if (lowerAll.includes("'none'") && lowerAll.length === 1) return false;
  for (const raw of sources) {
    const lower = raw.toLowerCase();
    if (lower === "'self'") {
      if (self && url.host === self.host && (url.protocol === self.protocol || (self.protocol === 'http:' && url.protocol === 'https:'))) return true;
      continue;
    }
    if (lower === '*') {
      if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || (self && url.protocol === self.protocol)) return true;
      continue;
    }
    if (SCHEME_RE.test(lower)) {
      if (url.protocol === lower || (lower === 'http:' && url.protocol === 'https:') || (lower === 'ws:' && url.protocol === 'wss:')) return true;
      continue;
    }
    const m = raw.startsWith("'") ? null : HOST_RE.exec(raw);
    if (!m) continue;
    const scheme = m[1]?.toLowerCase();
    const host = m[2]!.toLowerCase();
    const port = m[3];
    const path = m[4];
    if (scheme) {
      const s = `${scheme}:`;
      const ok = url.protocol === s || (s === 'http:' && url.protocol === 'https:') || (s === 'ws:' && url.protocol === 'wss:');
      if (!ok) continue;
    } else {
      const base = self?.protocol ?? 'https:';
      const ok = url.protocol === base || (base === 'http:' && url.protocol === 'https:');
      if (!ok) continue;
    }
    const h = url.hostname;
    if (host === '*') { /* any host */ } else if (host.startsWith('*.')) {
      if (!h.endsWith(host.slice(1))) continue;
    } else if (h !== host) continue;
    if (port !== '*') {
      const urlPort = url.port || defaultPort(url.protocol);
      const wanted = port ?? defaultPort(scheme ? `${scheme}:` : url.protocol);
      if (urlPort !== wanted && !(port === undefined && wanted === '80' && urlPort === '443')) continue;
    }
    if (path && path !== '/' && !pathMatches(path, url.pathname, mode)) continue;
    return true;
  }
  return false;
}

/**
 * URL a built file is served at: `docs/index.html` → `<root>docs/` (Apache's DirectoryIndex
 * and DirectorySlash), `docs/intro.html` → `<root>docs/intro.html`.
 */
export function pageUrl(file: string, root: URL): URL {
  const path = file.replace(/(^|\/)index\.html?$/i, '$1');
  return new URL(path.split('/').map(encodeURIComponent).join('/'), root);
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

export interface CheckContext {
  csp: ResolvedCspOptions;
  directives: Directives;
  policy: string;
  scan: HtmlScan;
  /** Site origin (Astro `site`), used to decide what `'self'` covers. */
  site?: URL | undefined;
  /** Path the site is served under (Astro `base`). Default `/`. */
  base?: string | undefined;
}

/** Checks the produced policy against itself and against the HTML it must protect. */
export function checkPolicy(ctx: CheckContext): Issue[] {
  const { csp, directives, policy, scan } = ctx;
  const issues: Issue[] = [];
  const err = (code: string, message: string) => issues.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => issues.push({ level: 'warning', code, message });

  // --- 1. Syntax of every directive -------------------------------------------------
  for (const [name, value] of directives) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) { err('csp-directive-name', `"${name}" is not a valid CSP directive name.`); continue; }
    if (!KNOWN_DIRECTIVES.has(name)) err('csp-unknown-directive', `unknown CSP directive "${name}" (typo?). Known directives: ${[...KNOWN_DIRECTIVES].join(', ')}.`);
    if (DEPRECATED[name]) warn('csp-deprecated-directive', `CSP directive "${name}": ${DEPRECATED[name]}.`);
    if (VALUELESS.has(name)) {
      if (value !== true && value.length > 0) err('csp-valueless', `CSP directive "${name}" takes no value.`);
      continue;
    }
    if (value === true || value.length === 0) {
      const required = REQUIRES_VALUE[name];
      if (required) err('csp-invalid-value', `CSP directive "${name}" has no value: ${required}`);
      else if (!['sandbox', 'trusted-types'].includes(name)) warn('csp-empty-directive', `CSP directive "${name}" has an empty source list, which blocks everything; writing "'none'" says so explicitly.`);
      continue;
    }
    for (const token of value) {
      if (/\s/.test(token)) {
        err('csp-forbidden-character', `CSP directive "${name}": ${JSON.stringify(token)} contains a space, so it would be written as several values. Give each value as its own array item.`);
        continue;
      }
      if (/[;,"\\\u0000-\u001f\u007f]/.test(token)) {
        err('csp-forbidden-character', `CSP directive "${name}": source ${JSON.stringify(token)} contains a forbidden character (; , " \\ or a control character).`);
        continue;
      }
      if (NON_SOURCE_LIST.has(name)) continue; // checked as a whole below
      const lower = token.toLowerCase();
      if (KEYWORDS.includes(lower) || /^(sha256|sha384|sha512|nonce)-/.test(lower)) {
        err('csp-unquoted-keyword', `CSP directive "${name}": "${token}" must be written with single quotes ('${token}'); without them it is read as a host name.`);
        continue;
      }
      if (token.startsWith("'")) {
        if (!QUOTED_KEYWORDS.has(lower) && !HASH_RE.test(token) && !NONCE_RE.test(token)) {
          err('csp-invalid-keyword', `CSP directive "${name}": unknown keyword ${token}.`);
        }
        continue;
      }
      if (!SCHEME_RE.test(token) && token !== '*' && !HOST_RE.test(token)) {
        err('csp-invalid-source', `CSP directive "${name}": "${token}" is not a valid source expression.`);
      }
    }
    const invalid = invalidValueMessage(name, value);
    if (invalid) err('csp-invalid-value', `CSP directive "${name}": ${invalid}`);
    if (!NON_SOURCE_LIST.has(name) && value.some((t) => t.toLowerCase() === "'none'") && value.length > 1) {
      err('csp-none-combined', `CSP directive "${name}": 'none' is ignored when combined with other sources; remove one of them.`);
    }
  }
  if (/,/.test(policy)) err('csp-comma', 'the policy contains a comma, which would split it into several policies.');

  // --- 2. Dangerous script sources ------------------------------------------------------
  const script = effectiveSources(directives, 'script');
  if (!script) {
    err('csp-no-script-src', 'the policy has neither script-src nor default-src: any script would be allowed.');
  } else {
    for (const name of ['script-src', 'script-src-elem', 'default-src']) {
      const v = directives.get(name);
      if (v === undefined || v === true) continue;
      if (name === 'default-src' && (directives.has('script-src') || directives.has('script-src-elem'))) continue;
      for (const t of v) {
        const l = t.toLowerCase();
        if (l === "'unsafe-inline'") err('csp-unsafe-inline', `${name} must not allow 'unsafe-inline': it defeats the purpose of hashing inline scripts.`);
        else if (l === "'unsafe-eval'" && !csp.allowUnsafeEval) err('csp-unsafe-eval', `${name} must not allow 'unsafe-eval' (set csp.allowUnsafeEval: true if a library really needs it).`);
        else if (l === '*' || l === 'http:' || l === 'https:' || l === 'data:') err('csp-script-wildcard', `${name} must not allow "${t}": it lets any site (or data: URL) provide scripts.`);
      }
    }
    const defaultSrc = directives.get('default-src');
    if (!directives.has('object-src') && !(Array.isArray(defaultSrc) && defaultSrc.some((s) => s.toLowerCase() === "'none'"))) {
      warn('csp-object-src', "object-src is not set to 'none': plugins (<object>, <embed>) fall back to default-src.");
    }
  }
  if (!directives.has('base-uri')) warn('csp-base-uri', "base-uri is not set: an injected <base> tag could redirect relative script URLs. Use base-uri 'self'.");

  // --- 3. Every inline script is allowed by the directive that applies to it -----------
  // Checked even with hashScripts: false (hashes may be written by hand).
  const inlineDetail = (i: Item) => ({ file: i.file, detail: `${i.detail} ${hashSource(i.text ?? '', 'sha256')}` });
  const uniqueBy = (items: Item[]) => {
    const seen = new Set<string>();
    return items.filter((i) => { const k = `${i.file}\u0000${i.text}\u0000${i.nonce ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
  };
  if (script) {
    const blocked = uniqueBy(scan.inlineScripts.filter((i) => !inlineElementAllowed(i, script.sources, 'script')));
    if (blocked.length > 0) {
      err('csp-inline-script-blocked', `${blocked.length} inline script(s) are not allowed by ${script.name} and will be blocked${csp.hashScripts ? '' : ' (csp.hashScripts is false: add their hashes yourself, or turn it back on)'}:\n${fmtLocations(blocked.map(inlineDetail))}`);
    }
  }

  // --- 3b. sandbox without allow-scripts runs no script at all ------------------------------
  const sandbox = directives.get('sandbox');
  if (sandbox !== undefined) {
    const flags = sandbox === true ? [] : sandbox.map((t) => t.toLowerCase());
    const hasScripts = scan.inlineScripts.length + scan.externalScripts.length + scan.eventHandlers.length > 0;
    if (!flags.includes('allow-scripts') && hasScripts) {
      err('csp-sandbox-scripts', `the sandbox directive has no allow-scripts flag, so no script will run, although the site has ${scan.inlineScripts.length} inline and ${scan.externalScripts.length} external script(s). Add allow-scripts to sandbox, or remove sandbox.`);
    }
  }

  // --- 4. Inline handlers and javascript: URLs ----------------------------------------------
  const scriptAttr = effectiveSources(directives, 'script', 'attr');
  if (scriptAttr) {
    const blocked = scan.eventHandlers.filter((h) => !attributeAllowed(h.text ?? '', scriptAttr.sources, 'script'));
    if (blocked.length > 0) {
      err('csp-event-handlers', `${blocked.length} inline event handler attribute(s) (onclick=… etc.) will be blocked by ${scriptAttr.name}. Move them to a <script> with addEventListener, or allow these exact values with 'unsafe-hashes' and their hashes in script-src-attr:\n${fmtLocations(blocked)}`);
    }
  }
  if (scan.javascriptUrls.length > 0) {
    err('csp-javascript-urls', `${scan.javascriptUrls.length} javascript: URL(s) will be blocked by the CSP:\n${fmtLocations(scan.javascriptUrls)}`);
  }

  // --- 5. Styles: each <style> element and each style attribute ------------------------------
  const style = effectiveSources(directives, 'style');
  if (style) {
    const unsafeInline = style.sources.some((s) => s.toLowerCase() === "'unsafe-inline'");
    const hasHashOrNonce = style.sources.some((s) => HASH_RE.test(s) || NONCE_RE.test(s));
    if (unsafeInline && hasHashOrNonce) {
      warn('csp-style-unsafe-inline-ignored', `${style.name} contains both hashes or nonces and 'unsafe-inline': browsers then ignore 'unsafe-inline'. Remove it from ${style.name} to make the policy say what it does.`);
    }
    const blocked = uniqueBy(scan.inlineStyles.filter((i) => !inlineElementAllowed(i, style.sources, 'style')));
    if (blocked.length > 0) {
      err('csp-inline-style-blocked', `${blocked.length} inline <style> element(s) are not allowed by ${style.name} and will be blocked. Enable csp.hashStyles, add their hashes, or allow 'unsafe-inline':\n${fmtLocations(blocked.map(inlineDetail))}`);
    }
  }
  // Attributes follow style-src-attr → style-src → default-src (never style-src-elem).
  const styleAttr = effectiveSources(directives, 'style', 'attr');
  if (styleAttr) {
    const blocked = scan.styleAttributes.filter((a) => !attributeAllowed(a.text ?? '', styleAttr.sources, 'style'));
    if (blocked.length > 0) {
      err('csp-style-attributes', `${blocked.length} style="…" attribute(s) will be blocked by ${styleAttr.name}. Add "style-src-attr": "'unsafe-inline'", allow these exact values with 'unsafe-hashes' and their hashes, or remove them:\n${fmtLocations(blocked)}`);
    }
  }

  // --- 6. <base> and external scripts/stylesheets ---------------------------------------------
  const origin = ctx.site ? new URL(ctx.site.origin) : new URL('https://self.invalid/');
  let basePath = ctx.base ?? '/';
  if (!basePath.startsWith('/')) basePath = `/${basePath}`;
  if (!basePath.endsWith('/')) basePath += '/';
  const root = new URL(basePath, origin);
  const baseUri = directives.get('base-uri');
  const blockedBases: Location[] = [];
  const documentBase = new Map<string, URL>();
  for (const file of scan.files) {
    const page = pageUrl(file, root);
    const href = scan.baseHrefs.get(file);
    let base = page;
    if (href !== undefined) {
      try {
        const candidate = new URL(href, page);
        // base-uri has no fallback: when absent, any base is allowed.
        if (Array.isArray(baseUri) && !urlMatchesSources(candidate, baseUri, origin)) {
          blockedBases.push({ file, detail: `<base href="${href}">` });
        } else {
          base = candidate;
        }
      } catch { /* invalid base: the browser ignores it too */ }
    }
    documentBase.set(file, base);
  }
  if (blockedBases.length > 0) {
    err('csp-blocked-base', `${blockedBases.length} <base> element(s) are not allowed by base-uri: the browser ignores them, so relative URLs resolve from the page address instead. Remove the <base> or allow its URL in base-uri:\n${fmtLocations(blockedBases)}`);
  }

  const integrityOnly: Location[] = [];
  const encodingDependent: Location[] = [];
  const checkExternal = (kind: 'script' | 'style', list: Item[], label: string) => {
    const eff = effectiveSources(directives, kind);
    if (!eff) return;
    const strictDynamic = kind === 'script' && eff.sources.some((s) => s.toLowerCase() === "'strict-dynamic'");
    const listed = listedHashes(eff.sources);
    const blocked: Location[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      let url: URL;
      try { url = new URL(item.detail, documentBase.get(item.file) ?? root); } catch { continue; }
      const key = `${url.href}\u0000${item.nonce ?? ''}\u0000${item.integrity ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const shown = { file: item.file, detail: item.detail === url.href ? item.detail : `${item.detail} (${url.href})` };
      if (item.nonce && eff.sources.includes(`'nonce-${item.nonce}'`)) continue;
      // With 'strict-dynamic', host, scheme and 'self' sources are ignored for parser-inserted scripts.
      if (!strictDynamic && urlMatchesSources(url, eff.sources, origin)) continue;
      // Blocked by the CSP3 path rule but allowed by browsers that decode the whole path: say so.
      if (!strictDynamic && urlMatchesSources(url, eff.sources, origin, 'decoded')) { encodingDependent.push(shown); continue; }
      // CSP3: an external script matches by integrity only if EVERY recognised SRI hash is listed
      // (checked in Chromium 158: with sha256+sha384 in integrity and only sha256 listed, it is blocked).
      // Unsupported algorithms and "?options" are ignored, as SRI parsing does.
      const sri = (item.integrity ?? '').split(/\s+/).filter(Boolean).map((t) => canonicalHash(`'${t.replace(/\?.*$/, '')}'`)).filter((h): h is string => !!h);
      if (kind === 'script' && sri.length > 0 && sri.every((h) => listed.has(h))) { integrityOnly.push(shown); continue; }
      blocked.push(shown);
    }
    if (blocked.length > 0) {
      const hint = strictDynamic
        ? `${eff.name} uses 'strict-dynamic': scripts written in the HTML need a nonce, or must be inserted by an allowed script.`
        : `Add their origin to ${eff.name}${ctx.site ? '' : ' (or set `site` in astro.config so that same-site absolute URLs count as \'self\')'}.`;
      err(`csp-blocked-${kind}`, `${blocked.length} external ${label}(s) are not allowed by ${eff.name} and will be blocked:\n${fmtLocations(blocked)}\n${hint}`);
    }
  };
  checkExternal('script', scan.externalScripts, 'script');
  checkExternal('style', scan.externalStylesheets, 'stylesheet');
  if (encodingDependent.length > 0) {
    warn('csp-path-encoding', `${encodingDependent.length} external resource(s) have an encoded character in their path (such as %2F) that browsers treat differently: blocked under the CSP Level 3 rule, allowed by Chromium. Use the plain path, or allow the folder:\n${fmtLocations(encodingDependent)}`);
  }
  if (integrityOnly.length > 0) {
    warn('csp-integrity-only', `${integrityOnly.length} external script(s) are allowed only through the hash of their integrity attribute. CSP Level 3 allows this, but browsers that do not implement it will block them; also allowing their origin is safer:\n${fmtLocations(integrityOnly)}`);
  }

  // --- 7. Two policies at once ---------------------------------------------------------------
  if (scan.metaCsp.length > 0) {
    warn('csp-meta-tag', `${scan.metaCsp.length} page(s) also carry a <meta http-equiv="Content-Security-Policy"> (Astro's security.csp?). The browser enforces both policies: a resource must pass both. Disable one of them to avoid surprises.\n${fmtLocations(scan.metaCsp.map((m) => ({ file: m.file, detail: m.detail.slice(0, 80) + (m.detail.length > 80 ? '…' : '') })), 3)}`);
  }
  if (csp.reportOnly) {
    warn('csp-report-only', 'the policy is sent as Content-Security-Policy-Report-Only: nothing is blocked' + (directives.has('report-uri') || directives.has('report-to') ? '.' : ', and without report-uri/report-to violations only appear in the browser console.'));
  }
  return issues;
}
