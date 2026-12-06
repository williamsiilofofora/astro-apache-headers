/**
 * Rendering the generated block, merging it into an existing .htaccess,
 * and reading the result back the way Apache does.
 */
import type { Issue } from './csp.js';

export const BEGIN_MARKER = '# BEGIN astro-apache-headers';
export const END_MARKER = '# END astro-apache-headers';

/**
 * Apache reads configuration lines into a buffer of MAX_STRING_LEN (8192) bytes,
 * terminating NUL included: 8191 bytes pass, 8192 make every request of the folder
 * fail with "500 — Line too long" (checked against Apache 2.4.58).
 */
export const APACHE_MAX_LINE_BYTES = 8191;

export class HtaccessError extends Error {
  override name = 'HtaccessError';
}

/**
 * Quotes a header value as an Apache directive argument, for mod_headers:
 * `%` is doubled (mod_headers would read `%x` as a format specifier) and the value
 * is wrapped in double quotes, or single quotes when it contains double quotes.
 */
export function quoteHeaderValue(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new HtaccessError(`header value ${JSON.stringify(value)} contains a control character or a line break.`);
  if (value.includes('\\')) throw new HtaccessError(`header value ${JSON.stringify(value)} contains a backslash, which Apache may read as an escape.`);
  const v = value.replace(/%/g, '%%');
  if (!v.includes('"')) return `"${v}"`;
  if (!v.includes("'")) return `'${v}'`;
  throw new HtaccessError(`header value ${JSON.stringify(value)} contains both single and double quotes.`);
}

export interface HeaderLine {
  name: string;
  value: string | false;
  /** `always` puts the header on every response, error pages included. */
  always: boolean;
}

export interface RenderInput {
  headers: HeaderLine[];
  /** Header name used for the CSP (`Content-Security-Policy` or `-Report-Only`), if any. */
  removePoweredBy: boolean;
  htmlCacheControl: string | false;
  version: string;
}

function header(h: HeaderLine, indent: string): string[] {
  if (h.value === false) return [`${indent}Header always unset ${h.name}`, `${indent}Header unset ${h.name}`];
  return [`${indent}Header ${h.always ? 'always ' : ''}set ${h.name} ${quoteHeaderValue(h.value)}`];
}

export function renderRootBlock(input: RenderInput, eol = '\n'): string {
  const lines = [
    BEGIN_MARKER,
    `# Generated at build time by astro-apache-headers ${input.version}.`,
    '# Anything between these two markers is overwritten on every build.',
    '<IfModule mod_headers.c>',
  ];
  for (const h of input.headers) lines.push(...header(h, '  '));
  if (input.removePoweredBy) lines.push('  # Do not advertise the PHP version', ...header({ name: 'X-Powered-By', value: false, always: true }, '  '));
  if (input.htmlCacheControl !== false) {
    lines.push(
      '  # HTML pages: always revalidate, so a new deployment is seen at once',
      '  <FilesMatch "\\.html?$">',
      ...header({ name: 'Cache-Control', value: input.htmlCacheControl, always: false }, '    '),
      '  </FilesMatch>',
    );
  }
  lines.push('</IfModule>', END_MARKER);
  return lines.join(eol);
}

export function renderAssetsBlock(version: string, eol = '\n'): string {
  return [
    BEGIN_MARKER,
    `# Generated at build time by astro-apache-headers ${version}.`,
    '# Files in this folder have a content hash in their name: they can be cached forever.',
    '<IfModule mod_headers.c>',
    '  Header set Cache-Control "public, max-age=31536000, immutable"',
    '</IfModule>',
    END_MARKER,
  ].join(eol);
}

export function detectEol(text: string | undefined): string {
  return text && /\r\n/.test(text) ? '\r\n' : '\n';
}

/**
 * Inserts the block into an existing .htaccess:
 * - between existing markers if present (exactly one pair, in order);
 * - otherwise appended at the end (later `Header set` directives win in Apache).
 */
export function mergeBlock(existing: string | undefined, block: string): { content: string; mode: 'created' | 'replaced' | 'appended' } {
  const eol = detectEol(existing);
  if (existing === undefined || existing.trim() === '') return { content: block + eol, mode: 'created' };
  const lines = existing.split(/\r?\n/);
  const begins = lines.flatMap((l, i) => (l.trim() === BEGIN_MARKER ? [i] : []));
  const ends = lines.flatMap((l, i) => (l.trim() === END_MARKER ? [i] : []));
  if (begins.length === 0 && ends.length === 0) {
    const body = existing.replace(/(\r?\n)*$/, '');
    return { content: body + eol + eol + block + eol, mode: 'appended' };
  }
  if (begins.length !== 1 || ends.length !== 1 || begins[0]! > ends[0]!) {
    throw new HtaccessError(`the existing .htaccess must contain the markers "${BEGIN_MARKER}" and "${END_MARKER}" exactly once each, in that order (found ${begins.length} BEGIN and ${ends.length} END).`);
  }
  const before = lines.slice(0, begins[0]);
  const after = lines.slice(ends[0]! + 1);
  return { content: [...before, ...block.split(/\r?\n/), ...after].join(eol), mode: 'replaced' };
}

// ---------------------------------------------------------------------------
// Reading the result back
// ---------------------------------------------------------------------------

/** Splits a directive line into arguments like Apache's ap_getword_conf. */
export function splitApacheArgs(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i]!)) i++;
    if (i >= line.length) break;
    const q = line[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      let out = '';
      while (j < line.length && line[j] !== q) {
        if (line[j] === '\\' && line[j + 1] === q) { out += q; j += 2; } else { out += line[j]; j++; }
      }
      args.push(out);
      i = j + 1;
    } else {
      let j = i;
      while (j < line.length && !/\s/.test(line[j]!)) j++;
      args.push(line.slice(i, j));
      i = j;
    }
  }
  return args;
}

export interface HeaderDirective {
  lineNumber: number;
  inBlock: boolean;
  action: string;
  name: string;
  /** Value with mod_headers `%%` unescaped. */
  value: string | undefined;
  rawLength: number;
}

/** Header name as Apache compares it: case-insensitive, optional trailing colon ("Name:"). */
export function normaliseHeaderName(name: string): string {
  return name.replace(/:$/, '').toLowerCase();
}

export interface ReadResult {
  directives: HeaderDirective[];
  longestLine: { lineNumber: number; bytes: number };
  /** Where the generated block starts, and the sections (<Files>, <If>…) it is nested in. */
  block?: { lineNumber: number; enclosing: string[] };
}

/**
 * Lists the active (non-comment) mod_headers `Header` directives of a .htaccess.
 * With `trustMarkers: false` (files the generator does not rewrite), lines between
 * the markers are treated like any other line.
 */
export function readHeaderDirectives(content: string, opts: { trustMarkers?: boolean } = {}): ReadResult {
  const trust = opts.trustMarkers ?? true;
  const physical = content.split(/\r?\n/);
  const directives: HeaderDirective[] = [];
  let inBlock = false;
  let block: ReadResult['block'];
  const sections: string[] = [];
  let longest = { lineNumber: 0, bytes: 0 };
  for (let i = 0; i < physical.length; i++) {
    const start = i;
    let line = physical[i]!;
    // Apache joins lines ending with a backslash.
    while (line.endsWith('\\') && i + 1 < physical.length) line = line.slice(0, -1) + physical[++i]!;
    const bytes = Buffer.byteLength(line, 'utf8');
    if (bytes > longest.bytes) longest = { lineNumber: start + 1, bytes };
    const trimmed = line.trim();
    if (trimmed === BEGIN_MARKER) {
      if (!block) block = { lineNumber: start + 1, enclosing: [...sections] };
      if (trust) inBlock = true;
      continue;
    }
    if (trimmed === END_MARKER) { inBlock = false; continue; }
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    // Track Apache sections (<Files …>, <If …>, <IfModule …>…) to know where the block sits.
    const close = /^<\/\s*([A-Za-z]+)\s*>/.exec(trimmed);
    if (close) { sections.pop(); continue; }
    const open = /^<\s*([A-Za-z]+)\b[^>]*>/.exec(trimmed);
    if (open) { sections.push(trimmed); continue; }
    const args = splitApacheArgs(trimmed);
    if (args[0]?.toLowerCase() !== 'header') continue;
    let k = 1;
    if (/^(always|onsuccess)$/i.test(args[k] ?? '')) k++;
    const action = (args[k] ?? '').toLowerCase();
    const name = (args[k + 1] ?? '').replace(/:$/, '');
    const value = args[k + 2];
    directives.push({
      lineNumber: start + 1,
      inBlock,
      action,
      name,
      value: value === undefined ? undefined : value.replace(/%%/g, '%'),
      rawLength: bytes,
    });
  }
  return { directives, longestLine: longest, ...(block ? { block } : {}) };
}

export interface HtaccessCheck {
  /**
   * Name of the CSP header generated by the package (`Content-Security-Policy` or
   * `-Report-Only`), or undefined when `csp: false` (then CSP lines are the user's business).
   */
  cspHeader?: string | undefined;
  /** Expected policy value, checked in the generated block of the root file. */
  policy?: string | undefined;
  /** Headers set by the package: touching them elsewhere is a conflict. */
  managed: HeaderLine[];
  /** The root .htaccess must contain the generated CSP directive. Default: true. */
  requireBlock?: boolean;
  /** Severity of a conflict on a managed header other than the CSP. Default: 'error'. */
  conflictLevel?: 'error' | 'warning';
  /** Shown in messages, e.g. `.htaccess` or `blog/.htaccess`. */
  label?: string;
  /**
   * What to check: `block` = the generated block and line lengths (on the merged file);
   * `outside` = the user's own lines (on the file as written by the user, so that line
   * numbers match it); `all` = both. Default: `all`.
   */
  scope?: 'all' | 'block' | 'outside';
  /**
   * Whether lines between the markers belong to the package (true for files it rewrites).
   * For other .htaccess files (subfolders), set false: every line is checked. Default: true.
   */
  trustMarkers?: boolean;
}

/**
 * Does a PCRE pattern use only constructs that mean the same thing in JavaScript?
 * A whitelist: literals, escaped punctuation, `.`, `^`, `$`, `|`, groups `( )` and `(?: )`,
 * classes `[...]` with ranges, `\d \w \s` (and upper-case), `\b \B` outside classes,
 * greedy or lazy quantifiers `* + ? {n} {n,} {n,m}`. Everything else (POSIX classes,
 * possessive quantifiers, \Q…\E, \x{…}, \p{…}, back-references, other (?…) groups,
 * verbs…) is refused, because JavaScript may compile it with a different meaning.
 */
export function isPortablePattern(p: string): boolean {
  let i = 0;
  let depth = 0;
  let atom = false; // is there something a quantifier can apply to?
  const SHORTHAND = /[dDwWsS]/;
  while (i < p.length) {
    const c = p[i]!;
    if (c === '\\') {
      const n = p[i + 1];
      if (n === undefined) return false;
      if (SHORTHAND.test(n)) { atom = true; i += 2; continue; }
      if (n === 'b' || n === 'B') { atom = false; i += 2; continue; }
      if (/[A-Za-z0-9]/.test(n)) return false; // \Q \x \p \k \1 \R \h \K \c \0 \N \t…
      atom = true; i += 2; continue; // escaped punctuation: a literal in both engines
    }
    if (c === '[') {
      let j = i + 1;
      const negated = p[j] === '^';
      if (negated) j++;
      if (p[j] === ']') return false; // PCRE: literal "]"; JavaScript: empty class
      let closed = false;
      let hasLetter = false;
      const literals: string[] = []; // literal characters, in order, to detect ranges
      while (j < p.length) {
        const d = p[j]!;
        if (d === ']') { closed = true; break; }
        if (d === '[') return false; // [:alpha:], [=a=], [.x.] in PCRE
        if (d === '\\') {
          const n = p[j + 1];
          if (n === undefined) return false;
          if (!SHORTHAND.test(n) && /[A-Za-z0-9]/.test(n)) return false; // \b, \x, \p… inside a class
          if (SHORTHAND.test(n) && p[j + 2] === '-' && p[j + 3] !== undefined && p[j + 3] !== ']') return false; // [\w-0]
          literals.push(SHORTHAND.test(n) ? '' : n);
          j += 2; continue;
        }
        if (d === '-' && literals.length > 0 && p[j + 1] !== undefined && p[j + 1] !== ']') {
          // Range a-b. Both bounds must be single characters: PCRE2 refuses "[0-\w]"
          // ("invalid range", Apache answers 500) while JavaScript reads it differently.
          const left = literals[literals.length - 1];
          if (!left) return false; // left bound is \d, \w… or the end of another range
          let right: string;
          if (p[j + 1] === '\\') {
            const n = p[j + 2];
            if (n === undefined || /[A-Za-z0-9]/.test(n)) return false; // \w, \d, \x41…
            right = n;
            j += 3;
          } else {
            if (p[j + 1] === '[') return false;
            right = p[j + 1]!;
            j += 2;
          }
          const from = left.charCodeAt(0);
          const to = right.charCodeAt(0);
          if (from > to) return false; // reversed range: compile error in both engines
          if (from <= 122 && to >= 65 && !(to < 97 && from > 90)) hasLetter = true;
          literals.push('');
          continue;
        }
        if (/[A-Za-z]/.test(d)) hasLetter = true;
        literals.push(d);
        j++;
      }
      if (!closed) return false;
      // The pattern is tested without case (request header names come in any case). For a
      // negated class with letters, that REDUCES the matches ([^A] would also exclude "a"):
      // the over-approximation no longer holds, so the pattern is not analysed.
      if (negated && hasLetter) return false;
      atom = true; i = j + 1; continue;
    }
    if (c === '(') {
      if (p[i + 1] === '?') {
        if (p[i + 2] !== ':') return false; // (?>…) (?=…) (?<n>…) (?i:…) (?#…) (?s)…
        i += 3;
      } else if (p[i + 1] === '*') {
        return false; // (*UTF), (*SKIP)…
      } else {
        i += 1;
      }
      depth++; atom = false; continue;
    }
    if (c === ')') { if (depth === 0) return false; depth--; atom = true; i++; continue; }
    if (c === '|') { atom = false; i++; continue; }
    if (c === '^' || c === '$') { atom = false; i++; continue; }
    if (c === '*' || c === '+' || c === '?' || c === '{') {
      if (!atom) return false;
      if (c === '{') {
        const q = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i));
        if (!q) return false; // "{,2}", "{2" … are read differently
        i += q[0].length;
      } else {
        i++;
      }
      if (p[i] === '+') return false; // possessive
      if (p[i] === '?') i++; // lazy: same set of matches
      atom = false; continue;
    }
    if (c === ']' || c === '}') return false; // literal in both, but avoid ambiguity
    atom = true; i++;
  }
  return depth === 0;
}

/**
 * `Header echo <regex>` copies every REQUEST header whose name matches into the response.
 * The name is chosen by the client, in any case, so the pattern is tested without case
 * (a safe over-approximation). Patterns outside the portable subset are reported as
 * unverifiable (returns undefined).
 */
export function echoMatcher(pattern: string): ((headerName: string) => boolean) | undefined {
  let p = pattern;
  const inline = /^\(\?([a-zA-Z]+)\)/.exec(p);
  if (inline) {
    if (!/^i+$/.test(inline[1]!)) return undefined;
    p = p.slice(inline[0].length);
  }
  if (!isPortablePattern(p)) return undefined;
  try {
    const re = new RegExp(p, 'i');
    return (name) => re.test(name);
  } catch {
    return undefined;
  }
}

const isCspName = (name: string) => /^content-security-policy(-report-only)?$/i.test(normaliseHeaderName(name));
const ADDING_ACTIONS = new Set(['set', 'append', 'add', 'merge', 'setifempty']);

/**
 * Checks a .htaccess after merging:
 * - nothing outside the generated block may touch the managed CSP header (set, unset, edit…);
 * - no second policy outside the block;
 * - the root file contains exactly one CSP directive, equal to the computed policy;
 * - no conflicting directive for the other managed headers;
 * - no line too long for Apache.
 */
export function checkHtaccess(content: string, expected: HtaccessCheck): Issue[] {
  const issues: Issue[] = [];
  const label = expected.label ?? '.htaccess';
  const add = (level: 'error' | 'warning', code: string, message: string) => issues.push({ level, code, message });
  const { directives, longestLine, block: blockPos } = readHeaderDirectives(content, { trustMarkers: expected.trustMarkers ?? true });
  const lines = content.split(/\r?\n/);
  const quote = (d: HeaderDirective) => `"${(lines[d.lineNumber - 1] ?? '').trim()}"`;
  const scope = expected.scope ?? 'all';
  const outside = scope !== 'block';
  const block = scope !== 'outside';

  if (block && (expected.trustMarkers ?? true) && blockPos && blockPos.enclosing.length > 0) {
    add('error', 'htaccess-block-scope', `the "${BEGIN_MARKER}" marker of ${label} (line ${blockPos.lineNumber}) is inside ${blockPos.enclosing.map((x) => `"${x}"`).join(' > ')}: the generated headers would only apply to part of the site, or not at all. Move the markers to the top level of the file, outside any <…> section.`);
  }

  if (block && longestLine.bytes > APACHE_MAX_LINE_BYTES) {
    add('error', 'htaccess-line-too-long', `line ${longestLine.lineNumber} of ${label} is ${longestLine.bytes} bytes long; Apache rejects lines over ${APACHE_MAX_LINE_BYTES} bytes and would answer every request with a 500 error. Reduce the number of distinct inline scripts (move them to files) or shorten the policy.`);
  }

  const ourCsp = expected.cspHeader ? normaliseHeaderName(expected.cspHeader) : undefined;

  // Header echo: the "name" is a regular expression over request header names.
  for (const d of outside ? directives : []) {
    if (d.inBlock || d.action !== 'echo') continue;
    const matches = echoMatcher(d.name);
    if (!matches) {
      add('error', 'htaccess-unverifiable', `line ${d.lineNumber} of ${label}, ${quote(d)}: this Header echo pattern cannot be checked (it uses regular expression syntax that this check cannot interpret with certainty, such as POSIX classes like [[:alpha:]]). It could copy request headers over the headers astro-apache-headers sets. Rewrite it with a simpler pattern, or remove it.`);
      continue;
    }
    const cspNames = ['content-security-policy', 'content-security-policy-report-only'];
    if (ourCsp && matches(ourCsp)) {
      add('error', 'htaccess-csp-conflict', `line ${d.lineNumber} of ${label}, ${quote(d)}, copies a ${expected.cspHeader} header sent by the client into the response, next to the generated one (Apache checked: the client's value is added). Remove that line or narrow its pattern.`);
    } else if (ourCsp && cspNames.some((n) => matches(n))) {
      add('error', 'htaccess-duplicate-csp', `line ${d.lineNumber} of ${label}, ${quote(d)}, copies a client-supplied policy header into the response. Remove that line or narrow its pattern.`);
    }
    for (const h of expected.managed) {
      if (isCspName(h.name) || !matches(normaliseHeaderName(h.name))) continue;
      add(expected.conflictLevel ?? 'error', 'htaccess-header-conflict', `line ${d.lineNumber} of ${label}, ${quote(d)}, copies a "${h.name}" header sent by the client into the response, next to the value astro-apache-headers sets (Apache checked: "X-Frame-Options: DENY, ALLOWALL"). Remove that line or narrow its pattern.`);
    }
  }

  if (ourCsp) {
    for (const d of outside ? directives : []) {
      if (d.inBlock || d.action === 'echo' || !isCspName(d.name)) continue;
      if (normaliseHeaderName(d.name) === ourCsp) {
        add('error', 'htaccess-csp-conflict', `line ${d.lineNumber} of ${label}, ${quote(d)}, ${d.action === 'unset' ? 'removes' : 'changes'} the ${expected.cspHeader} header generated by astro-apache-headers. Remove that line, or set csp: false to manage the CSP yourself.`);
      } else if (ADDING_ACTIONS.has(d.action)) {
        add('error', 'htaccess-duplicate-csp', `line ${d.lineNumber} of ${label}, ${quote(d)}, sends a second policy (${d.name}) next to the generated ${expected.cspHeader}. Remove that line, or set csp: false.`);
      }
    }
    if (block && (expected.requireBlock ?? true)) {
      const ours = directives.filter((d) => d.inBlock && normaliseHeaderName(d.name) === ourCsp);
      if (ours.length !== 1) add('error', 'htaccess-csp-missing', `the generated block of ${label} should contain exactly one ${expected.cspHeader} directive (found ${ours.length}).`);
      else if (ours[0]!.action !== 'set') add('error', 'htaccess-csp-action', `the ${expected.cspHeader} directive must use "set" (found "${ours[0]!.action}").`);
      else if (ours[0]!.value !== expected.policy) add('error', 'htaccess-csp-mismatch', `the ${expected.cspHeader} value read back from ${label} differs from the computed policy (quoting problem?).`);
    }
  }

  const managed = new Map(expected.managed.map((h) => [normaliseHeaderName(h.name), h]));
  for (const d of outside ? directives : []) {
    if (d.inBlock || d.action === 'echo') continue;
    const name = normaliseHeaderName(d.name);
    if (isCspName(name)) continue;
    const ours = managed.get(name);
    if (!ours) continue;
    if (ours.value === false && d.action === 'unset') continue; // unsetting twice is harmless
    add(expected.conflictLevel ?? 'error', 'htaccess-header-conflict', `line ${d.lineNumber} of ${label}, ${quote(d)}, also handles "${d.name}", which astro-apache-headers sets. Remove that line, or disable the corresponding option, so that only one value is sent.`);
  }
  return issues;
}
