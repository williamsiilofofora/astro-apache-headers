/**
 * Public options of astro-apache-headers and their resolution against defaults.
 *
 * Every security header can be turned off with `false`. Defaults are a strict but
 * practical baseline for a static Astro site (no third-party scripts).
 */

export type HashAlgorithm = 'sha256' | 'sha384' | 'sha512';

/**
 * A CSP directive value:
 * - a string (`"'self' data:"`) or an array of sources (`["'self'", 'data:']`)
 * - `true` for directives without a value (`upgrade-insecure-requests`)
 * - `false` to remove a default directive
 */
export type CspDirectiveValue = string | string[] | boolean;

export interface CspOptions {
  /**
   * Directives merged over the defaults. Keys are directive names
   * (`'script-src'`, `'img-src'`…). Use `false` to drop a default directive.
   */
  directives?: Record<string, CspDirectiveValue>;
  /**
   * Replace the default directives entirely instead of merging. Default: `false`.
   */
  replaceDefaults?: boolean;
  /** Hash inline `<script>` elements and add the hashes to `script-src`. Default: `true`. */
  hashScripts?: boolean;
  /**
   * Hash inline `<style>` elements and add the hashes to `style-src`.
   * Default: `false` (the default `style-src` allows `'unsafe-inline'`, which hashes would disable).
   */
  hashStyles?: boolean;
  /** Hash algorithm. Default: `'sha256'`. */
  algorithm?: HashAlgorithm;
  /** Send `Content-Security-Policy-Report-Only` instead of an enforced policy. Default: `false`. */
  reportOnly?: boolean;
  /**
   * Allow `'unsafe-eval'` in `script-src` without failing strict mode
   * (some libraries need it). Default: `false`.
   */
  allowUnsafeEval?: boolean;
}

export interface HstsOptions {
  /** Seconds. Default: `31536000` (1 year). */
  maxAge?: number;
  /** Default: `false` — only enable if every subdomain is served over HTTPS. */
  includeSubDomains?: boolean;
  /** Default: `false`. Requires `includeSubDomains` and `maxAge >= 31536000`. */
  preload?: boolean;
}

export interface CacheOptions {
  /**
   * `Cache-Control: public, max-age=31536000, immutable` for the hashed assets
   * folder (`build.assets`, `_astro` by default). Default: `true`.
   */
  immutableAssets?: boolean;
  /** Cache-Control value for `.html` files, or `false` to leave it alone. Default: `'no-cache'`. */
  html?: string | false;
}

export type PermissionsPolicy = Record<string, string[] | string>;

export interface ApacheHeadersOptions {
  /** Content-Security-Policy, sent as a real HTTP header. `false` to disable. */
  csp?: CspOptions | false;
  /** Strict-Transport-Security. `false` to disable. */
  hsts?: HstsOptions | false;
  /** X-Frame-Options. Default: `'DENY'`. */
  frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
  /** `X-Content-Type-Options: nosniff`. Default: `true`. */
  contentTypeOptions?: boolean;
  /** Referrer-Policy. Default: `'strict-origin-when-cross-origin'`. */
  referrerPolicy?: string | false;
  /**
   * Permissions-Policy, as an object (`{ camera: [], geolocation: ['self'] }`)
   * or a raw header string. Default: camera, microphone, geolocation, payment and usb disabled.
   */
  permissionsPolicy?: PermissionsPolicy | string | false;
  /** Cross-Origin-Opener-Policy. Default: `'same-origin'`. */
  crossOriginOpenerPolicy?: string | false;
  /** Remove `X-Powered-By` (added by PHP on shared hosting). Default: `true`. */
  removePoweredBy?: boolean;
  /** Any other response header to set (`string`) or unset (`false`). */
  headers?: Record<string, string | false>;
  /** Caching rules. `false` to disable all of them. */
  cache?: CacheOptions | false;
  /**
   * Strict mode: any problem found in the produced policy or `.htaccess` stops the build.
   * When `false`, problems are reported as warnings. Default: `true`.
   */
  strict?: boolean;
}

export const DEFAULT_CSP_DIRECTIVES: Readonly<Record<string, CspDirectiveValue>> = Object.freeze({
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
  'upgrade-insecure-requests': true,
});

export const DEFAULT_PERMISSIONS_POLICY: Readonly<PermissionsPolicy> = Object.freeze({
  camera: [],
  microphone: [],
  geolocation: [],
  payment: [],
  usb: [],
});

export interface ResolvedCspOptions {
  directives: Map<string, string[] | true>;
  hashScripts: boolean;
  hashStyles: boolean;
  algorithm: HashAlgorithm;
  reportOnly: boolean;
  allowUnsafeEval: boolean;
}

export interface ResolvedOptions {
  csp: ResolvedCspOptions | false;
  hsts: Required<HstsOptions> | false;
  frameOptions: 'DENY' | 'SAMEORIGIN' | false;
  contentTypeOptions: boolean;
  referrerPolicy: string | false;
  permissionsPolicy: string | false;
  crossOriginOpenerPolicy: string | false;
  removePoweredBy: boolean;
  headers: Array<[string, string | false]>;
  cache: { immutableAssets: boolean; html: string | false };
  strict: boolean;
}

/** Thrown for invalid options, before anything is generated. */
export class OptionsError extends Error {
  override name = 'OptionsError';
}

function toSources(name: string, value: CspDirectiveValue): string[] | true | undefined {
  if (value === false) return undefined;
  if (value === true) return true;
  const list = Array.isArray(value) ? value : value.split(/\s+/);
  const sources = list.map((s) => {
    if (typeof s !== 'string') throw new OptionsError(`csp.directives['${name}'] must contain strings only.`);
    return s.trim();
  }).filter(Boolean);
  return sources;
}

/** Normalises a directive name the same way browsers do (ASCII lower-case). */
export function normaliseDirectiveName(name: string): string {
  return name.trim().toLowerCase();
}

function resolveCsp(csp: CspOptions | false | undefined): ResolvedCspOptions | false {
  if (csp === false) return false;
  const c = csp ?? {};
  const algorithm = c.algorithm ?? 'sha256';
  if (!['sha256', 'sha384', 'sha512'].includes(algorithm)) {
    throw new OptionsError(`csp.algorithm must be 'sha256', 'sha384' or 'sha512' (got ${JSON.stringify(algorithm)}).`);
  }
  const directives = new Map<string, string[] | true>();
  const base = c.replaceDefaults ? {} : DEFAULT_CSP_DIRECTIVES;
  for (const [name, value] of Object.entries(base)) {
    const s = toSources(name, value);
    if (s !== undefined) directives.set(name, s);
  }
  for (const [rawName, value] of Object.entries(c.directives ?? {})) {
    const name = normaliseDirectiveName(rawName);
    if (value === undefined) continue;
    if (typeof value !== 'boolean' && typeof value !== 'string' && !Array.isArray(value)) {
      throw new OptionsError(`csp.directives['${rawName}'] must be a string, an array of strings or a boolean.`);
    }
    const s = toSources(name, value);
    if (s === undefined) directives.delete(name);
    else directives.set(name, s);
  }
  return {
    directives,
    hashScripts: c.hashScripts ?? true,
    hashStyles: c.hashStyles ?? false,
    algorithm,
    reportOnly: c.reportOnly ?? false,
    allowUnsafeEval: c.allowUnsafeEval ?? false,
  };
}

/** Serialises a Permissions-Policy object to its structured-header form. */
export function serialisePermissionsPolicy(policy: PermissionsPolicy): string {
  return Object.entries(policy)
    .map(([feature, allow]) => {
      if (!/^[a-z][a-z0-9-]*$/.test(feature)) {
        throw new OptionsError(`permissionsPolicy: invalid feature name ${JSON.stringify(feature)}.`);
      }
      const list = typeof allow === 'string' ? allow.split(/\s+/).filter(Boolean) : allow;
      if (list.length === 1 && list[0] === '*') return `${feature}=*`;
      const items = list.map((item) => {
        const v = item.replace(/^'(self|src)'$/, '$1');
        if (v === 'self' || v === 'src' || v === '*') return v;
        if (/^https?:\/\/[^\s"]+$/.test(v)) return `"${v.replace(/\/$/, '')}"`;
        if (/^"https?:\/\/[^\s"]+"$/.test(v)) return v;
        throw new OptionsError(
          `permissionsPolicy.${feature}: ${JSON.stringify(item)} is not 'self', 'src', '*' or an origin like https://example.com.`,
        );
      });
      return `${feature}=(${items.join(' ')})`;
    })
    .join(', ');
}

export function resolveOptions(options: ApacheHeadersOptions = {}): ResolvedOptions {
  if (options === null || typeof options !== 'object') throw new OptionsError('options must be an object.');

  let hsts: ResolvedOptions['hsts'] = false;
  if (options.hsts !== false) {
    const h = options.hsts ?? {};
    hsts = {
      maxAge: h.maxAge ?? 31536000,
      includeSubDomains: h.includeSubDomains ?? false,
      preload: h.preload ?? false,
    };
    if (!Number.isInteger(hsts.maxAge) || hsts.maxAge < 0) {
      throw new OptionsError(`hsts.maxAge must be a non-negative integer (got ${String(h.maxAge)}).`);
    }
  }

  const frameOptions = options.frameOptions === undefined ? 'DENY' : options.frameOptions;
  if (frameOptions !== false && frameOptions !== 'DENY' && frameOptions !== 'SAMEORIGIN') {
    throw new OptionsError(`frameOptions must be 'DENY', 'SAMEORIGIN' or false (ALLOW-FROM is obsolete; use CSP frame-ancestors).`);
  }

  let permissionsPolicy: string | false;
  const pp = options.permissionsPolicy;
  if (pp === false) permissionsPolicy = false;
  else if (typeof pp === 'string') permissionsPolicy = pp.trim();
  else permissionsPolicy = serialisePermissionsPolicy(pp ?? DEFAULT_PERMISSIONS_POLICY);

  const headers: Array<[string, string | false]> = [];
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      throw new OptionsError(`headers: ${JSON.stringify(name)} is not a valid header name.`);
    }
    if (value !== false && typeof value !== 'string') {
      throw new OptionsError(`headers['${name}'] must be a string or false.`);
    }
    headers.push([name, value]);
  }

  const cache = options.cache === false
    ? { immutableAssets: false, html: false as const }
    : { immutableAssets: options.cache?.immutableAssets ?? true, html: options.cache?.html ?? 'no-cache' };

  return {
    csp: resolveCsp(options.csp),
    hsts,
    frameOptions,
    contentTypeOptions: options.contentTypeOptions ?? true,
    referrerPolicy: options.referrerPolicy === undefined ? 'strict-origin-when-cross-origin' : options.referrerPolicy,
    permissionsPolicy,
    crossOriginOpenerPolicy: options.crossOriginOpenerPolicy === undefined ? 'same-origin' : options.crossOriginOpenerPolicy,
    removePoweredBy: options.removePoweredBy ?? true,
    headers,
    cache,
    strict: options.strict ?? true,
  };
}
