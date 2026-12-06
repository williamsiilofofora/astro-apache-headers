# Changelog

## 0.1.6 — unreleased

Fixes from the review of 0.1.5.

- **`Header echo` and range bounds:** a class range must go from one single character to another. `^[0-\w]$` was considered analysable, while PCRE2 refuses to compile it: Apache then answers every request with a 500 error (checked: "Header echo regex could not be compiled"). Ranges whose bound is `\w`, `\d`, `\x41`… are now unverifiable, as are reversed ranges.
- **`report-uri`:** the README now says exactly what is checked: URL references accepted by Node's URL parser (`/csp/%ZZ` passes it, although it is not valid percent-encoding).
- **Package metadata:** `repository`, `homepage` and `bugs` point to `github.com/williamsiilofofora/astro-apache-headers`.

## 0.1.5 — unreleased

Fixes from the review of 0.1.4.

- **`Header echo` and negated classes:** patterns are tested without case, because the client chooses the case of the header names it sends. For a negated class with letters, that *reduces* the matches: `^[^x]-Frame-Options$` copies `X-Frame-Options` in Apache (checked: `DENY, ALLOWALL`) but was reported as matching nothing. Negated classes containing letters (directly or in a range) are now unverifiable.
- **`report-uri`:** each value must be a valid URL reference (absolute, or relative such as `/csp-report`); `https://[` is refused.
- **Release files:** `package-lock.json` now carries the same version as `package.json` (it still said 0.1.0); a test checks it.

## 0.1.4 — unreleased

Fixes from the review of 0.1.3.

- **`Header echo`:** a pattern was considered checked as soon as JavaScript compiled it, but JavaScript can give a PCRE pattern another meaning. `^[[:alpha:]-]+$` copies `X-Frame-Options` in Apache (checked: `DENY, ALLOWALL`) while it matched nothing in JavaScript. Only a whitelisted subset with the same meaning in both engines is now analysed; anything else (POSIX classes, possessive quantifiers, `\Q…\E`, `\x{…}`, `\p{…}`, back-references, `(?…)` groups other than `(?:…)`, verbs…) is reported as unverifiable.
- **Directives that need a value:** `require-trusted-types-for`, `report-to`, `report-uri` and `webrtc` without a value are errors (they were accepted with the "empty source list" warning). `report-to` must be one valid endpoint name. Real empty source lists such as `img-src: []` keep their warning.
- **Array items with spaces** (`['alpha beta']`, `["'self' data:"]`) are refused: they would be written as several values.

## 0.1.3 — unreleased

Fixes from the review of 0.1.2. Each one has a regression test; real behaviour checked in Chromium 158 and Apache 2.4.

- **`integrity`:** an external script allowed by hashes is accepted only if *every* recognised hash of its `integrity` attribute is in the policy (Chromium blocks it otherwise; checked). Unsupported algorithms and `?options` are ignored, as SRI does.
- **`Header echo`:** its argument is a regular expression over request header names, copied into the response (Apache checked: `X-Frame-Options: DENY, ALLOWALL`, and the client's policy appended to the CSP). A pattern that can match a managed header is now a conflict; a pattern JavaScript cannot compile is reported as unverifiable.
- **Directive values:** `require-trusted-types-for` (only `'script'`), `sandbox` flags, `webrtc`, `trusted-types` and `report-to` are validated.
- **Speculation rules:** `<script type="speculationrules">` is allowed by `'inline-speculation-rules'` (checked in Chromium); ordinary scripts on the same page are still checked.
- **Event handlers:** only real event handler attributes count (list taken from Chromium 158, plus touch and SVG animation events). `once="…"` is no longer reported.
- **Crash:** `'default-src': true` (an empty list) with `object-src` removed threw a `TypeError`; it is now an empty list with a warning.
- **README:** `'strict-dynamic'` wording (nonce or `integrity` hashes); the package does not generate nonces but recognises those in the HTML.

## 0.1.2 — unreleased

Fixes from the second review of 0.1.1. Each one has a regression test; the `.htaccess` ones are also proven on a real Apache, and the validator verdicts are compared with what Chromium really does.

**Ways to lose the CSP that the build accepted (each confirmed on Apache 2.4):**
- Header names are compared like Apache does: `Header always unset Content-Security-Policy:` (final colon) removed the CSP unnoticed.
- In subfolder `.htaccess` files, which are not rewritten, lines between the markers were skipped: an `unset` there removed the CSP for that folder. Every line of those files is now checked.
- The generated block placed inside a section (`<Files>`, `<If>`, `<IfModule>`…) left most or all pages without CSP. The markers must now be at the top level of the file.
- A `.htaccess` to write that is a symbolic link or has several hard links is refused before writing; linked `.htaccess` files, folders and pages are reported, since they cannot be verified.

**Validator: cases reported as fine although the browser blocks them:**
- Each `<style>` element and each inline script is checked against the directive that applies to it (hash in any algorithm, nonce, or effective `'unsafe-inline'`). Before, any hash in the list was enough for styles.
- `hashScripts: false` no longer only warns: inline scripts must be allowed by hand-written hashes, or the build stops.
- `sandbox` without `allow-scripts` on a site with scripts is an error.
- With `'strict-dynamic'`, a `<script src>` written in the HTML without a matching nonce is an error (was a warning).

**Validator: valid policies that were refused:**
- `'unsafe-hashes'` with the hash of an exact `style` or event handler value is accepted.
- An empty source list is accepted with a warning suggesting `'none'`.
- A `<base href>` refused by `base-uri` is reported, and URLs are then resolved from the page, as browsers do.
- Hashes next to `'unsafe-inline'` in `style-src` are a warning (valid but misleading), no longer an error.

**Browser differences, now reported as warnings:**
- `%2F` and other encoded characters in paths: blocked under the CSP Level 3 rule, but allowed by Chromium 158 (checked). Error when both readings block.
- External scripts allowed only by the hash of their `integrity` attribute: allowed by Chromium 158 (checked), not guaranteed elsewhere.

**Documentation:** what the checks cover and their limits; errors that stay fatal with `strict: false`; Node requirement of the package versus that of the installed Astro version; advice on long policies (distinct contents, hash sizes per algorithm).

## 0.1.1 — unreleased

Fixes from the review of 0.1.0.

- **Security:** any `Header` directive outside the generated block that touches the generated CSP header (`unset`, `edit`, `append`…) now stops the build, with the line number in your own `.htaccess`. Placed after the block, an `unset` removed the CSP in Apache. Also applies to `Content-Security-Policy-Report-Only` in report-only mode, and to `.htaccess` files in subfolders.
- **Safety:** the assets folder (`build.assets`, `--assets`) must be a subfolder of the build output. `.`, `..` and absolute paths are refused before anything is written; previously `.` replaced the security block with the cache rule.
- `csp: false` keeps a hand-written CSP instead of reporting it as a duplicate.
- `style="…"` attributes are checked against `style-src-attr` → `style-src` → `default-src` (not `style-src-elem`). Same for inline event handlers with `script-src-attr`.
- External scripts and stylesheets: paths in sources are compared case-sensitively, and relative URLs are resolved from each page's address (`<base href>` and Astro `base` included). New `base` option for the API and `--base` for the CLI.
- Build works on Windows (no `rm`/`chmod` in `package.json`); `npm pack` builds `dist/` through `prepack`; new `npm run test:pack`.
- `test:pack` spawns no shell (Windows paths with spaces, such as `C:\Program Files\nodejs`, broke it) and tests Astro 5, 6 and 7 by default. Astro tests stop with one clear message when Node is too old for the test site's Astro.
- `engines.node` is now `>=20.19.0` (required by `entities` 9, used by `parse5` 8.1). Astro peer range is now `^5 || ^6 || ^7`.

## 0.1.0 — unreleased

First version.
