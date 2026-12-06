import { describe, expect, it } from 'vitest';
import { OptionsError, resolveOptions, serialisePermissionsPolicy } from '../../src/options.js';

describe('resolveOptions', () => {
  it('applies the defaults', () => {
    const o = resolveOptions();
    expect(o.strict).toBe(true);
    expect(o.frameOptions).toBe('DENY');
    expect(o.hsts).toEqual({ maxAge: 31536000, includeSubDomains: false, preload: false });
    expect(o.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(o.permissionsPolicy).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    expect(o.crossOriginOpenerPolicy).toBe('same-origin');
    expect(o.cache).toEqual({ immutableAssets: true, html: 'no-cache' });
    expect(o.csp && o.csp.directives.get('script-src')).toEqual(["'self'"]);
    expect(o.csp && o.csp.directives.get('upgrade-insecure-requests')).toBe(true);
  });

  it('merges CSP directives, removes with false, accepts strings and arrays', () => {
    const o = resolveOptions({
      csp: { directives: { 'IMG-SRC': "'self' data: https://img.example.com", 'upgrade-insecure-requests': false, 'worker-src': ["'self'", 'blob:'] } },
    });
    if (!o.csp) throw new Error('csp');
    expect(o.csp.directives.get('img-src')).toEqual(["'self'", 'data:', 'https://img.example.com']);
    expect(o.csp.directives.has('upgrade-insecure-requests')).toBe(false);
    expect(o.csp.directives.get('worker-src')).toEqual(["'self'", 'blob:']);
  });

  it('can replace the defaults entirely', () => {
    const o = resolveOptions({ csp: { replaceDefaults: true, directives: { 'default-src': "'none'" } } });
    expect(o.csp && [...o.csp.directives.keys()]).toEqual(['default-src']);
  });

  it('disables everything that is set to false', () => {
    const o = resolveOptions({
      csp: false, hsts: false, frameOptions: false, contentTypeOptions: false, referrerPolicy: false,
      permissionsPolicy: false, crossOriginOpenerPolicy: false, removePoweredBy: false, cache: false,
    });
    expect(o).toMatchObject({
      csp: false, hsts: false, frameOptions: false, contentTypeOptions: false, referrerPolicy: false,
      permissionsPolicy: false, crossOriginOpenerPolicy: false, removePoweredBy: false,
      cache: { immutableAssets: false, html: false },
    });
  });

  it('rejects invalid options early', () => {
    expect(() => resolveOptions({ frameOptions: 'ALLOW-FROM x' as never })).toThrow(OptionsError);
    expect(() => resolveOptions({ hsts: { maxAge: -1 } })).toThrow(/maxAge/);
    expect(() => resolveOptions({ csp: { algorithm: 'md5' as never } })).toThrow(/algorithm/);
    expect(() => resolveOptions({ headers: { 'Bad Header': 'x' } })).toThrow(/header name/);
    expect(() => resolveOptions({ csp: { directives: { 'img-src': 42 as never } } })).toThrow(OptionsError);
  });
});

describe('serialisePermissionsPolicy', () => {
  it('serialises allowlists', () => {
    expect(serialisePermissionsPolicy({ camera: [], geolocation: ["'self'", 'https://maps.example.com/'], fullscreen: '*' }))
      .toBe('camera=(), geolocation=(self "https://maps.example.com"), fullscreen=*');
  });
  it('rejects garbage', () => {
    expect(() => serialisePermissionsPolicy({ camera: ['evil.com'] })).toThrow(/origin/);
    expect(() => serialisePermissionsPolicy({ 'Bad Feature': [] })).toThrow(/feature/);
  });
});
