# astro-apache-headers

**English** · [Français](./README.fr.md)

# astro-apache-headers

[![npm version](https://img.shields.io/npm/v/astro-apache-headers?logo=npm&color=CB3837)](https://www.npmjs.com/package/astro-apache-headers)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.19.0-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Astro](https://img.shields.io/badge/Astro-5%20%7C%206%20%7C%207-7C3AED?logo=astro&logoColor=white)](https://astro.build/)
[![CI](https://github.com/williamsiilofofora/astro-apache-headers/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/williamsiilofofora/astro-apache-headers/actions/workflows/ci.yml)


An Astro integration for **static sites hosted on Apache shared hosting** (OVH, o2switch, Hostinger, Infomaniak…). At build time it writes a `.htaccess` that sends:

- a real **`Content-Security-Policy` HTTP header**, with the SHA-256 hashes of every inline script computed automatically;
- the usual **security headers**, all configurable: HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, Cross-Origin-Opener-Policy, and removal of `X-Powered-By`;
- **long-term caching** for `/_astro/` (fingerprinted files) and revalidation for HTML pages.

Before writing anything, it checks the policy and the `.htaccess` files against the built HTML: the scripts, styles and attributes it finds, and the ways it knows a `.htaccess` can remove or narrow the CSP. A problem it detects stops the build (see [Strict checks](#strict-checks) for what is covered).

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import apacheHeaders from 'astro-apache-headers';

export default defineConfig({
  site: 'https://example.com',
  integrations: [apacheHeaders()],
});
```

## Why

On a static build with no adapter, Astro's `security.csp` can only put the policy in a `<meta>` tag. A `<meta>` policy has limits:

- it cannot use `frame-ancestors`, `report-uri` or `sandbox`;
- it does not protect anything that comes before the tag, or non-HTML responses.

Shared hosts have no adapter to set headers, but they all run Apache with `.htaccess` files. Writing that file by hand means keeping a list of hashes in sync with every inline script on every page. This integration does it for you on each build and checks the result.

## Install

```sh
npm install astro-apache-headers
```

Then add it to `integrations` as shown above. Requirements:

- Astro 5, 6 or 7 with `output: 'static'`;
- Node 20.19 or later for this package. Your Astro version may ask for more: Astro checks Node itself and stops if it is too old. For example, Astro 6.0 needs Node 22.12 and Astro 7.4.14 needs Node 22.23.4;
- Apache 2.4 with `mod_headers` and `AllowOverride` allowing `FileInfo` (the default on shared hosting).

Versions tested before release: Astro 5.0.9, 5.18.2, 6.0.8, 6.4.8, 7.0.9 and 7.4.14 (installed from the packed `.tgz`), on Node 22.23 and, for Astro 5, Node 20.19.0. The test site, Apache and Chromium checks run with Astro 7.4.

## What you get

`dist/.htaccess` (your own rules from `public/.htaccess` are kept, see below):

```apache
# BEGIN astro-apache-headers
# Generated at build time by astro-apache-headers 0.1.6.
# Anything between these two markers is overwritten on every build.
<IfModule mod_headers.c>
  Header always set Content-Security-Policy "default-src 'self'; script-src 'self' 'sha256-glJu…' 'sha256-yOX5…'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests"
  Header always set Strict-Transport-Security "max-age=31536000"
  Header always set X-Frame-Options "DENY"
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
  Header always set Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  Header always set Cross-Origin-Opener-Policy "same-origin"
  # Do not advertise the PHP version
  Header always unset X-Powered-By
  Header unset X-Powered-By
  # HTML pages: always revalidate, so a new deployment is seen at once
  <FilesMatch "\.html?$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
# END astro-apache-headers
```

`dist/_astro/.htaccess`:

```apache
<IfModule mod_headers.c>
  Header set Cache-Control "public, max-age=31536000, immutable"
</IfModule>
```

The cache rule lives in its own `.htaccess` inside the assets folder. It therefore works whatever your `base` and `build.assets` settings are. The assets folder must be a subfolder of the build output: `.`, `..` or an absolute path stop the build before anything is written.

## Your existing `.htaccess`

Put your own rules (redirects, `ErrorDocument`, `mod_expires`, compression…) in `public/.htaccess`. Astro copies it to `dist/`, then the integration:

- **replaces** the content between `# BEGIN astro-apache-headers` and `# END astro-apache-headers`, if you placed these two markers in your file (to choose where the block goes). They must be at the top level of the file, not inside a `<Files>`, `<If>`, `<IfModule>`… section, otherwise the headers would not apply to the whole site and the build stops;
- otherwise **appends** the block at the end of the file.

Everything outside the markers is left untouched. Running the build again gives the same file.

If your own rules also touch a header that the integration manages, the build stops and names the line, with its number in your `public/.htaccess`. This covers a hand-written `Content-Security-Policy` or `X-Frame-Options`, and also `Header unset`, `edit` or `append` on the generated CSP, with or without a final colon after the name: placed after the block, an `unset` removes the CSP in Apache. Remove that line or turn off the matching option.

`.htaccess` files in subfolders (copied from `public/blog/.htaccess`, for example) apply on top of the root one. The same rule holds there for the CSP, and every line is checked, markers included, since the integration does not rewrite these files. For the other managed headers, a per-folder override is reported as a warning.

To keep a CSP you write yourself, set `csp: false`: your lines are then left alone and the other headers are still generated.

## Options

All options are optional. Use `false` to turn a header off.

```js
apacheHeaders({
  csp: {
    directives: {
      'img-src': ["'self'", 'data:', 'https://images.example.com'],
      'connect-src': "'self' https://api.example.com",
      'upgrade-insecure-requests': false,   // remove a default directive
    },
    hashScripts: true,       // hash inline <script> elements (default)
    hashStyles: false,       // hash inline <style> elements (see "Styles")
    algorithm: 'sha256',     // or 'sha384', 'sha512'
    reportOnly: false,       // send Content-Security-Policy-Report-Only
    allowUnsafeEval: false,  // accept 'unsafe-eval' in strict mode
    replaceDefaults: false,  // start from an empty policy instead of the defaults
  },
  hsts: { maxAge: 31536000, includeSubDomains: false, preload: false },
  frameOptions: 'DENY',                        // or 'SAMEORIGIN'
  contentTypeOptions: true,                    // X-Content-Type-Options: nosniff
  referrerPolicy: 'strict-origin-when-cross-origin',
  permissionsPolicy: { camera: [], microphone: [], geolocation: [], payment: [], usb: [] },
  crossOriginOpenerPolicy: 'same-origin',
  removePoweredBy: true,
  headers: { 'Cross-Origin-Resource-Policy': 'same-origin' }, // any other header (false = unset)
  cache: { immutableAssets: true, html: 'no-cache' },
  strict: true,
  onGenerated(result) { /* result.policy, result.scriptHashes, result.issues… */ },
});
```

### Default policy

| Directive | Default value |
| --- | --- |
| `default-src` | `'self'` |
| `script-src` | `'self'` + hashes of inline scripts |
| `style-src` | `'self' 'unsafe-inline'` |
| `img-src` | `'self' data:` |
| `font-src`, `connect-src` | `'self'` |
| `object-src` | `'none'` |
| `base-uri`, `form-action` | `'self'` |
| `frame-ancestors` | `'none'` |
| `upgrade-insecure-requests` | (on) |

Hashes are added to `script-src-elem` instead if you define that directive. If you remove `script-src`, it is created from `default-src`.

### Permissions-Policy

Give an object; each feature takes a list of allowed origins:

```js
permissionsPolicy: { geolocation: ["'self'", 'https://maps.example.com'], camera: [], fullscreen: '*' }
// → geolocation=(self "https://maps.example.com"), camera=(), fullscreen=*
```

You can also give a raw header string.

## Strict checks

The integration checks the policy against the HTML it has to protect: every inline script, `<style>` element, `style="…"` attribute, event handler and external script or stylesheet found in the built pages. It reports the incompatibilities it knows how to detect (listed below); it cannot prove that a policy will never break anything, so still browse the site once with the developer tools open.

With `strict: true` (the default), the build stops if any of these checks fails, and nothing is written. With `strict: false`, they are reported as warnings and the files are written.

**Always fatal, even with `strict: false`** (writing would be unsafe or impossible): unusable options, an assets folder that is not a subfolder of the build output, broken markers, and a `.htaccess` to write that is a symbolic link or has several hard links.

**Policy syntax**

- Unknown directive names (catches typos such as `scrpit-src`).
- Invalid or missing values for directives that are not source lists: `require-trusted-types-for` (needs `'script'`), `report-to` (needs one endpoint name), `report-uri` (needs URL references that Node's URL parser accepts, absolute or relative such as `/csp-report`), `webrtc` (needs `'allow'` or `'block'`), `sandbox` flags, `trusted-types` names.
- An array item that contains a space (`['\'self\' data:']`): it would be written as several values.
- Keywords written without quotes: `self` instead of `'self'` is read as a host name.
- `'none'` combined with other sources (it is then ignored).
- Commas, semicolons, double quotes or control characters inside a source.

**Script safety**

- `'unsafe-inline'`, `'unsafe-eval'`, `*`, `http:`, `https:` or `data:` in `script-src`.
- No `script-src` and no `default-src` at all.

**What the browser would block**

- Each inline `<script>` must be allowed by the directive that applies to it (`script-src-elem`, then `script-src`, then `default-src`): by its hash (in any algorithm), its nonce, or `'unsafe-inline'` when no hash or nonce makes browsers ignore it. Inline speculation rules (`<script type="speculationrules">`) are also allowed by `'inline-speculation-rules'`. This is checked even with `hashScripts: false`, for hashes written by hand.
- Each `<style>` element likewise (`style-src-elem`, then `style-src`, then `default-src`).
- Each `style="…"` attribute (`style-src-attr`, then `style-src`, then `default-src`) and each event handler such as `onclick="…"` (`script-src-attr`, then `script-src`, then `default-src`): allowed by `'unsafe-inline'`, or by `'unsafe-hashes'` together with the hash of that exact value. Only real event handler attributes count (the list comes from Chromium, plus touch and SVG animation events): an attribute such as `once="…"` is not one.
- `javascript:` URLs.
- `sandbox` without `allow-scripts` while the site has scripts: no script would run.
- External scripts and stylesheets from a source the policy does not allow, for example an analytics script left out of `script-src`. Relative URLs are resolved from the address of each page (`docs/index.html` is served at `/docs/`), taking Astro's `base` into account. Paths are compared case-sensitively. With `'strict-dynamic'`, hosts and `'self'` are not enough for a script written in the HTML: the validator checks its nonce or its `integrity` hashes.
- A `<base href>` refused by `base-uri`: browsers ignore it, so URLs are then resolved from the page address.

**The `.htaccess` files**

- Outside the generated block, any `Header` directive on the generated CSP header (`set`, `unset`, `edit`, `append`…), in the root `.htaccess` or in a subfolder one, and a second policy. `Header echo` takes a regular expression and copies the matching headers sent by the client into the response: a pattern that can match a managed header is refused. Only a simple subset of the PCRE syntax is analysed (literals, `.`, `^`, `$`, `|`, groups, character classes, ranges between two single characters, `\d \w \s`, ordinary quantifiers); any other construct, such as POSIX classes like `[[:alpha:]]`, is reported as unverifiable, since its meaning could not be reproduced with certainty. Because the client chooses the case of the header names it sends, patterns are tested without case; a negated class containing letters (`[^x]`) would then match less than in Apache, so it is reported as unverifiable too. Header names are compared like Apache does: without case, and with or without a final colon (`Content-Security-Policy:`).
- In the root `.htaccess`, another managed header set outside the block. In a subfolder `.htaccess`, the same is only a warning (a per-folder override can be intended).
- Markers inside a section (`<Files>`, `<If>`, `<IfModule>`…): the headers would only apply to part of the site, or not at all.
- In subfolder `.htaccess` files, which the integration does not rewrite, markers have no special meaning: every line is checked.
- A `.htaccess` that is a symbolic link, and folders or pages that are symbolic links (they are not scanned).
- The CSP value read back from the file differs from the computed one.
- A line longer than 8,191 bytes. Apache answers every request with a 500 error ("Line too long") beyond that limit, which was measured on Apache 2.4.58.
- Invalid values for HSTS preload, Referrer-Policy and Cross-Origin-Opener-Policy.

Warnings, which never stop the build:

- Astro's own `security.csp` is enabled too (two policies would apply, and a resource must pass both).
- Report-only mode.
- `object-src` or `base-uri` missing.
- An empty source list (it blocks everything; `'none'` says so explicitly).
- Hashes or nonces next to `'unsafe-inline'` (browsers then ignore `'unsafe-inline'`).
- An external script allowed only by the hashes of its `integrity` attribute: CSP Level 3 allows it when *every* recognised hash of the attribute is in the policy, and Chromium does it, but other browsers may not. If one hash is missing, it is an error (Chromium blocks the script).
- An encoded character such as `%2F` in a path that browsers treat differently: blocked under the CSP Level 3 rule, allowed by Chromium.

**Known limit:** event handlers and `style` attributes are checked value by value, but whatever JavaScript inserts at run time is not visible to a build-time check.

### Apache details handled for you

- `%` is written as `%%`: `mod_headers` reads `%` as a format specifier, and a single `%` (from a percent-encoded URL, for example) makes Apache answer every request with a 500 error.
- Values that contain double quotes, such as Permissions-Policy origins, are wrapped in single quotes.
- Security headers use `Header always`, so error pages (404, 403…) are protected too.
- `X-Powered-By` is removed from both of Apache's header tables, because PHP adds it to the "on success" table.

## Styles

Astro may put inline `<style>` elements in pages, depending on `build.inlineStylesheets`. The default `style-src 'self' 'unsafe-inline'` allows them. To hash them instead:

```js
apacheHeaders({
  csp: { hashStyles: true, directives: { 'style-src': "'self'" } },
});
```

Remove `'unsafe-inline'` from `style-src` when you do this: browsers ignore it as soon as a hash is present, so keeping both is misleading (the checks warn about it). `style="…"` attributes are not covered by these hashes. To allow a few known values, use `'style-src-attr': "'unsafe-hashes' 'sha256-…'"` with the hash of each exact value; to allow any, use `'style-src-attr': "'unsafe-inline'"`.

## Post-processing the HTML after `astro build`

If another script changes the HTML after Astro (minification, renaming, comment removal), the hashes must be computed after it. Use the command line at the end of that script instead of the integration:

```sh
astro build && node scripts/postbuild.mjs && astro-apache-headers dist --site https://example.com
```

If the site is served under a path, add `--base /blog/` (by default, the path of `--site`). The CLI reads its options from `apache-headers.config.mjs` (default export) or `--config <file>`. `--check` computes and checks without writing. It exits with code 1 when a check fails.

The same function is available from JavaScript:

```js
import { generateApacheHeaders } from 'astro-apache-headers';
await generateApacheHeaders({ outDir: 'dist', site: 'https://example.com', options: { /* … */ } });
```

## Things to know

- **One policy for the whole site.** It contains the hashes of all inline scripts of all pages. This is what makes `<ClientRouter />` navigations work, because the first page's policy stays in force when the next page's scripts run.
- **Static output only.** HTML rendered on demand cannot be hashed at build time. In strict mode, the build stops if the project uses `output: 'server'`.
- **The package does not generate nonces.** A nonce must change on every response, which a static file cannot do. Nonces already present in the HTML are recognised during validation, but for a static site, prefer hashes.
- **Many different inline scripts make a long line.** The policy holds one hash per *distinct* script content: the same script on 100 pages counts once, and a long script takes no more room than a short one. With SHA-256, each hash takes about 54 bytes, so around 140 distinct inline scripts fill a 8,191-byte line (SHA-384 and SHA-512 take about 74 and 98 bytes). The check stops the build before that happens. If you get close, move to files the scripts whose content changes from page to page, such as scripts that embed page-specific data.
- **`mod_headers` missing?** The block is wrapped in `<IfModule mod_headers.c>`, so the site keeps working, but no header is sent. Check once after deploying:
  ```sh
  curl -sI https://example.com/ | grep -i content-security-policy
  ```
- **HSTS.** Only set `includeSubDomains` if every subdomain works over HTTPS. Only set `preload` if you mean it: leaving the browsers' preload list takes months.
- **Rolling out.** Start with `csp: { reportOnly: true }`, browse the site with the developer tools open, then remove `reportOnly`.

## Development

```sh
npm install
npm test             # unit tests + builds of the fixture Astro site
npm run test:apache  # same site served by a real Apache 2.4, checked with HTTP requests and Chromium,
                     # plus each validator verdict compared with what Chromium really blocks
npm run test:pack    # npm pack, then install the .tgz in fresh Astro 5, 6 and 7 sites outside the repo, build, run the CLI
npm run test:pack -- --astro 5.0.9,7.4.14   # same, for chosen Astro versions
```

The scripts run on Windows, macOS and Linux (no shell commands, no shell spawned). `npm pack` builds `dist/` by itself (`prepack`). For each major version, `test:pack` installs the newest Astro that supports your Node. The test site itself uses Astro 7.4, which needs Node 22.23.4 or later; with an older Node, the Astro tests stop with one message saying so.

`test:apache` needs Apache 2.4 (`apache2` or `httpd`; set `APACHE_BIN` and `APACHE_MODULES` to use a specific install). The browser tests also need a Chromium that `playwright-core` can launch (`CHROMIUM_PATH`). Without them, these tests are reported as skipped; set `AAH_REQUIRE_APACHE=1` and `AAH_REQUIRE_BROWSER=1` to make a missing Apache or Chromium fail the run instead. On Windows with Laragon, for example (adjust the version folder):

```powershell
$env:APACHE_BIN = "C:\laragon\bin\apache\httpd-2.4.62-240904-win64-VS17\bin\httpd.exe"
$env:APACHE_MODULES = "C:\laragon\bin\apache\httpd-2.4.62-240904-win64-VS17\modules"
npm run test:apache
```

These tests check that:

- every header arrives as computed, on pages, directory URLs, assets and 404 pages;
- every inline and bundled script runs with no CSP violation, including after `<ClientRouter />` navigations;
- a script injected after the build is blocked;
- an `unset` after the generated block really removes the CSP in Apache, and the build refuses it;
- the 8,191-byte line limit matches the real Apache.

## License

[MIT](./LICENSE)
