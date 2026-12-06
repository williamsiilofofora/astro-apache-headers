/**
 * Scans built HTML files with a spec-compliant parser (parse5), so that the text
 * we hash is exactly the text the browser hashes (newline normalisation included).
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { parse } from 'parse5';
import { EVENT_HANDLER_ATTRIBUTES } from './event-handlers.js';
import type { HashAlgorithm } from './options.js';

/** Minimal structural view of parse5 nodes (avoids depending on its type exports). */
interface P5Attr { name: string; value: string; prefix?: string }
interface P5Node {
  nodeName: string;
  tagName?: string;
  attrs?: P5Attr[];
  childNodes?: P5Node[];
  content?: P5Node;
  value?: string;
}

/** JavaScript MIME type essences, from the HTML standard. */
const JS_MIME = new Set([
  'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
  'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
  'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
  'text/x-ecmascript', 'text/x-javascript',
]);

/** Inline script types that the browser checks against `script-src`. Others are inert data blocks. */
export function isCspCheckedScriptType(type: string | undefined): boolean {
  if (type === undefined) return true;
  const t = type.trim().toLowerCase();
  if (t === '' || t === 'module' || t === 'importmap' || t === 'speculationrules') return true;
  const essence = t.split(';')[0]!.trim();
  return JS_MIME.has(essence);
}

export function hashSource(text: string, algorithm: HashAlgorithm): string {
  return `'${algorithm}-${createHash(algorithm).update(text, 'utf8').digest('base64')}'`;
}

export interface Location { file: string; detail: string }

/** An inline element, attribute or external resource, kept with what CSP matching needs. */
export interface Item extends Location {
  /** Script/style text, or attribute value. */
  text?: string;
  /** `nonce` attribute, if any. */
  nonce?: string;
  /** `integrity` attribute of an external script, if any. */
  integrity?: string;
  /** `type` attribute of a script, lower-cased, if any (e.g. `module`, `speculationrules`). */
  type?: string;
}

export interface HtmlScan {
  files: string[];
  /** Hash source expression → files where the inline script appears. */
  scriptHashes: Map<string, string[]>;
  styleHashes: Map<string, string[]>;
  inlineStyleElements: number;
  /** Every inline executable `<script>` (non-empty), with its text and nonce. */
  inlineScripts: Item[];
  /** Every inline `<style>` (non-empty), with its text and nonce. */
  inlineStyles: Item[];
  styleAttributes: Item[];
  eventHandlers: Item[];
  javascriptUrls: Location[];
  externalScripts: Item[];
  externalStylesheets: Item[];
  metaCsp: Location[];
  /** First `<base href>` of each file, when present. */
  baseHrefs: Map<string, string>;
}

const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'data']);

function attr(node: P5Node, name: string): string | undefined {
  return node.attrs?.find((a) => (a.prefix ? `${a.prefix}:${a.name}` : a.name) === name)?.value;
}

function textOf(node: P5Node): string {
  let out = '';
  for (const c of node.childNodes ?? []) if (c.nodeName === '#text') out += c.value ?? '';
  return out;
}

function optional<T extends Record<string, string | undefined>>(o: T): Partial<Record<keyof T, string>> {
  const out: Partial<Record<keyof T, string>> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k as keyof T] = v;
  return out;
}

function add(map: Map<string, string[]>, key: string, file: string): void {
  const list = map.get(key);
  if (!list) map.set(key, [file]);
  else if (!list.includes(file)) list.push(file);
}

/** Recursively lists `.html` / `.htm` files, sorted for deterministic output. */
export async function listHtmlFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    const entries = await readdir(d, { withFileTypes: true });
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && /\.html?$/i.test(e.name)) out.push(p);
    }
  }
  await walk(dir);
  return out.sort();
}

export function emptyScan(): HtmlScan {
  return {
    files: [], scriptHashes: new Map(), styleHashes: new Map(), inlineStyleElements: 0,
    inlineScripts: [], inlineStyles: [], styleAttributes: [], eventHandlers: [], javascriptUrls: [], externalScripts: [],
    externalStylesheets: [], metaCsp: [], baseHrefs: new Map(),
  };
}

/** Scans one HTML document and accumulates findings into `scan`. */
export function scanHtml(html: string, file: string, algorithm: HashAlgorithm, scan: HtmlScan): void {
  const doc = parse(html) as unknown as P5Node;
  scan.files.push(file);

  const visit = (node: P5Node): void => {
    const tag = node.tagName?.toLowerCase();
    if (tag) {
      for (const a of node.attrs ?? []) {
        const name = (a.prefix ? `${a.prefix}:${a.name}` : a.name).toLowerCase();
        if (EVENT_HANDLER_ATTRIBUTES.has(name)) scan.eventHandlers.push({ file, detail: `<${tag} ${name}="…">`, text: a.value });
        else if (name === 'style') scan.styleAttributes.push({ file, detail: `<${tag} style="…">`, text: a.value });
        else if (URL_ATTRS.has(name) && /^javascript:/i.test(a.value.replace(/[\u0000- ]/g, ''))) {
          scan.javascriptUrls.push({ file, detail: `<${tag} ${name}="javascript:…">` });
        }
      }

      if (tag === 'script') {
        const src = attr(node, 'src');
        const extra = optional({ nonce: attr(node, 'nonce'), integrity: attr(node, 'integrity') });
        if (src !== undefined) {
          if (isCspCheckedScriptType(attr(node, 'type'))) scan.externalScripts.push({ file, detail: src, ...extra });
        } else if (isCspCheckedScriptType(attr(node, 'type'))) {
          const text = textOf(node);
          // An inline script with empty source text is never executed nor checked.
          if (text !== '') {
            add(scan.scriptHashes, hashSource(text, algorithm), file);
            const type = attr(node, 'type')?.trim().toLowerCase();
            scan.inlineScripts.push({ file, detail: type ? `<script type="${type}">` : '<script>', text, ...extra, ...(type ? { type } : {}) });
          }
        }
      } else if (tag === 'style') {
        scan.inlineStyleElements++;
        const text = textOf(node);
        if (text !== '') {
          add(scan.styleHashes, hashSource(text, algorithm), file);
          scan.inlineStyles.push({ file, detail: '<style>', text, ...optional({ nonce: attr(node, 'nonce') }) });
        }
      } else if (tag === 'link') {
        const rel = (attr(node, 'rel') ?? '').toLowerCase().split(/\s+/);
        const href = attr(node, 'href');
        if (rel.includes('stylesheet') && href) scan.externalStylesheets.push({ file, detail: href, ...optional({ nonce: attr(node, 'nonce'), integrity: attr(node, 'integrity') }) });
      } else if (tag === 'base') {
        const href = attr(node, 'href');
        if (href !== undefined && !scan.baseHrefs.has(file)) scan.baseHrefs.set(file, href);
      } else if (tag === 'meta') {
        if ((attr(node, 'http-equiv') ?? '').trim().toLowerCase() === 'content-security-policy') {
          scan.metaCsp.push({ file, detail: attr(node, 'content') ?? '' });
        }
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content) visit(node.content); // <template> contents
  };
  visit(doc);
}

/** Scans every HTML file of a build output directory. File names in the result are relative, with `/`. */
export async function scanDirectory(dir: string, algorithm: HashAlgorithm): Promise<HtmlScan> {
  const scan = emptyScan();
  for (const path of await listHtmlFiles(dir)) {
    const rel = relative(dir, path).split(sep).join('/');
    scanHtml(await readFile(path, 'utf8'), rel, algorithm, scan);
  }
  return scan;
}
