import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyScan, hashSource, isCspCheckedScriptType, scanHtml } from '../../src/html.js';

const sha = (t: string, alg = 'sha256') => `'${alg}-${createHash(alg).update(t).digest('base64')}'`;
const scanOf = (html: string) => { const s = emptyScan(); scanHtml(html, 'index.html', 'sha256', s); return s; };

describe('hashSource', () => {
  it('matches the well-known CSP example', () => {
    // Example from the CSP Level 3 specification family / MDN: sha256 of "alert('Hello, world.');"
    expect(hashSource("alert('Hello, world.');", 'sha256')).toBe("'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng='");
    expect(hashSource('x', 'sha384')).toBe(sha('x', 'sha384'));
  });
});

describe('isCspCheckedScriptType', () => {
  it.each([[undefined], [''], ['module'], ['text/javascript'], ['application/javascript; charset=utf-8'], ['importmap'], ['speculationrules'], [' MODULE ']])('%s is checked', (t) => {
    expect(isCspCheckedScriptType(t)).toBe(true);
  });
  it.each([['application/ld+json'], ['application/json'], ['text/template'], ['text/plain']])('%s is a data block', (t) => {
    expect(isCspCheckedScriptType(t)).toBe(false);
  });
});

describe('scanHtml', () => {
  it('hashes executable inline scripts only', () => {
    const s = scanOf(`<!doctype html><head>
      <script>a()</script>
      <script type="module">b()</script>
      <script type="importmap">{"imports":{}}</script>
      <script type="application/ld+json">{"@type":"X"}</script>
      <script></script>
      <script src="/x.js"></script>
    </head>`);
    expect([...s.scriptHashes.keys()].sort()).toEqual([sha('a()'), sha('b()'), sha('{"imports":{}}')].sort());
    expect(s.externalScripts).toEqual([{ file: 'index.html', detail: '/x.js' }]);
  });

  it('normalises CRLF like the browser does', () => {
    const s = scanOf('<script>a();\r\nb();\r</script>');
    expect([...s.scriptHashes.keys()]).toEqual([sha('a();\nb();\n')]);
  });

  it('does not decode entities inside scripts and keeps whitespace', () => {
    const s = scanOf('<script>\n  if (a &amp;&amp; b) {}\n</script>');
    expect([...s.scriptHashes.keys()]).toEqual([sha('\n  if (a &amp;&amp; b) {}\n')]);
  });

  it('finds scripts inside <template> and inline SVG', () => {
    const s = scanOf('<template><script>t()</script></template><svg><script>s()</script></svg>');
    expect([...s.scriptHashes.keys()].sort()).toEqual([sha('t()'), sha('s()')].sort());
  });

  it('deduplicates the same script across files', () => {
    const s = emptyScan();
    scanHtml('<script>same()</script>', 'a.html', 'sha256', s);
    scanHtml('<script>same()</script>', 'b.html', 'sha256', s);
    expect(s.scriptHashes.get(sha('same()'))).toEqual(['a.html', 'b.html']);
  });

  it('reports what hashes cannot allow', () => {
    const s = scanOf(`<button onclick="go()">x</button><a href=" javascript:void(0)">y</a>
      <div style="color:red"></div><style>p{}</style><link rel="preload stylesheet" href="https://cdn.example.com/a.css">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'">`);
    expect(s.eventHandlers).toHaveLength(1);
    expect(s.javascriptUrls).toHaveLength(1);
    expect(s.styleAttributes).toHaveLength(1);
    expect(s.inlineStyleElements).toBe(1);
    expect([...s.styleHashes.keys()]).toEqual([sha('p{}')]);
    expect(s.externalStylesheets[0]?.detail).toBe('https://cdn.example.com/a.css');
    expect(s.metaCsp).toHaveLength(1);
  });

  it('ignores commented-out markup', () => {
    const s = scanOf('<!-- <script>old()</script> <a onclick="x()"> -->');
    expect(s.scriptHashes.size).toBe(0);
    expect(s.eventHandlers).toHaveLength(0);
  });
});
