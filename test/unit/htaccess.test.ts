import { describe, expect, it } from 'vitest';
import {
  APACHE_MAX_LINE_BYTES, BEGIN_MARKER, END_MARKER, checkHtaccess, HtaccessError, mergeBlock, quoteHeaderValue,
  readHeaderDirectives, renderRootBlock, splitApacheArgs,
} from '../../src/htaccess.js';

const block = `${BEGIN_MARKER}\nHeader always set X-Test "1"\n${END_MARKER}`;

describe('quoteHeaderValue', () => {
  it('doubles % for mod_headers and picks a safe quote', () => {
    expect(quoteHeaderValue("default-src 'self'")).toBe(`"default-src 'self'"`);
    expect(quoteHeaderValue('report-uri /r?a=1%20b')).toBe('"report-uri /r?a=1%%20b"');
    expect(quoteHeaderValue('geolocation=(self "https://x.com")')).toBe(`'geolocation=(self "https://x.com")'`);
  });
  it('refuses values that cannot be written safely', () => {
    expect(() => quoteHeaderValue('a\nb')).toThrow(HtaccessError);
    expect(() => quoteHeaderValue('a\\b')).toThrow(HtaccessError);
    expect(() => quoteHeaderValue(`a"b'c`)).toThrow(HtaccessError);
  });
});

describe('splitApacheArgs', () => {
  it('reads arguments like ap_getword_conf', () => {
    expect(splitApacheArgs(`Header always set X "a \\"b\\" c" env=foo`)).toEqual(['Header', 'always', 'set', 'X', 'a "b" c', 'env=foo']);
    expect(splitApacheArgs(`Header set X 'it "is"'`)).toEqual(['Header', 'set', 'X', 'it "is"']);
  });
});

describe('mergeBlock', () => {
  it('creates, appends, replaces', () => {
    expect(mergeBlock(undefined, block)).toEqual({ content: `${block}\n`, mode: 'created' });
    const appended = mergeBlock('Options -Indexes\n\n\n', block);
    expect(appended).toEqual({ content: `Options -Indexes\n\n${block}\n`, mode: 'appended' });
    const user = `Options -Indexes\n${BEGIN_MARKER}\nold stuff\n${END_MARKER}\nErrorDocument 404 /404.html\n`;
    expect(mergeBlock(user, block)).toEqual({ content: `Options -Indexes\n${block}\nErrorDocument 404 /404.html\n`, mode: 'replaced' });
  });
  it('is idempotent', () => {
    const once = mergeBlock('Options -Indexes\n', block).content;
    expect(mergeBlock(once, block).content).toBe(once);
  });
  it('keeps CRLF files in CRLF', () => {
    const r = mergeBlock(`A\r\n${BEGIN_MARKER}\r\nx\r\n${END_MARKER}\r\nB\r\n`, block.replace(/\n/g, '\r\n'));
    expect(r.content).toBe(`A\r\n${block.replace(/\n/g, '\r\n')}\r\nB\r\n`);
  });
  it('refuses broken markers', () => {
    expect(() => mergeBlock(`${BEGIN_MARKER}\n`, block)).toThrow(HtaccessError);
    expect(() => mergeBlock(`${END_MARKER}\n${BEGIN_MARKER}\n`, block)).toThrow(HtaccessError);
    expect(() => mergeBlock(`${BEGIN_MARKER}\n${END_MARKER}\n${BEGIN_MARKER}\n${END_MARKER}\n`, block)).toThrow(HtaccessError);
  });
});

describe('readHeaderDirectives / checkHtaccess', () => {
  const policy = "default-src 'self'; img-src https://x.com/a%20b/";
  const managed = [{ name: 'Content-Security-Policy', value: policy, always: true }, { name: 'X-Frame-Options', value: 'DENY', always: true }];
  const root = renderRootBlock({
    headers: managed, removePoweredBy: true, htmlCacheControl: 'no-cache', version: 'test',
  });

  it('reads back exactly the computed policy', () => {
    const d = readHeaderDirectives(root).directives.find((x) => x.name === 'Content-Security-Policy');
    expect(d?.value).toBe(policy);
    expect(d?.inBlock).toBe(true);
    expect(checkHtaccess(root, { cspHeader: 'Content-Security-Policy', policy, managed })).toEqual([]);
  });

  it('ignores commented directives', () => {
    const c = `# Header always set Content-Security-Policy "x"\n${root}`;
    expect(checkHtaccess(c, { cspHeader: 'Content-Security-Policy', policy, managed })).toEqual([]);
  });

  it('detects a second CSP and conflicting headers outside the block', () => {
    const c = `Header always set Content-Security-Policy "__CSP__"\nHeader set X-Frame-Options SAMEORIGIN\nHeader unset X-Powered-By\n${root}`;
    const codes = checkHtaccess(c, { cspHeader: 'Content-Security-Policy', policy, managed: [...managed, { name: 'X-Powered-By', value: false, always: true }] }).map((i) => i.code);
    expect(codes).toEqual(['htaccess-csp-conflict', 'htaccess-header-conflict']);
  });

  it('detects continuation lines', () => {
    const c = `Header always set \\\n  Content-Security-Policy "x"\n${root}`;
    expect(checkHtaccess(c, { cspHeader: 'Content-Security-Policy', policy, managed }).map((i) => i.code)).toContain('htaccess-csp-conflict');
  });

  it('other CSP header written by hand: setting it is a second policy (refused), unsetting it is harmless', () => {
    const c = `Header always set Content-Security-Policy-Report-Only "default-src 'none'"\n${root}`;
    expect(checkHtaccess(c, { cspHeader: 'Content-Security-Policy', policy, managed }).map((i) => i.code)).toEqual(['htaccess-duplicate-csp']);
    const u = `Header unset Content-Security-Policy-Report-Only\n${root}`;
    expect(checkHtaccess(u, { cspHeader: 'Content-Security-Policy', policy, managed })).toEqual([]);
  });

  it('detects a value that does not read back identically', () => {
    const tampered = root.replace("default-src 'self'", "default-src 'none'");
    expect(checkHtaccess(tampered, { cspHeader: 'Content-Security-Policy', policy, managed }).map((i) => i.code)).toEqual(['htaccess-csp-mismatch']);
  });

  it('detects lines Apache would reject', () => {
    const pre = 'Header always set X-Long "';
    const ok = pre + 'a'.repeat(APACHE_MAX_LINE_BYTES - pre.length - 1) + '"';
    expect(Buffer.byteLength(ok)).toBe(APACHE_MAX_LINE_BYTES);
    expect(checkHtaccess(ok, { managed: [] })).toEqual([]);
    expect(checkHtaccess(ok.replace('"a', '"aa'), { managed: [] }).map((i) => i.code)).toEqual(['htaccess-line-too-long']);
  });
});
