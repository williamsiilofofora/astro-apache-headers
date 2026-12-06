#!/usr/bin/env node
/**
 * astro-apache-headers [dir] [--config file] [--site url] [--assets name] [--check]
 *
 * Runs the same generation as the integration on an existing build folder.
 * Useful when another script changes the HTML after `astro build`.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ApacheHeadersError, generateApacheHeaders } from './generate.js';
import type { ApacheHeadersOptions } from './options.js';

const HELP = `Usage: astro-apache-headers [dir] [options]

Generates dir/.htaccess (default dir: dist) with a Content-Security-Policy header
hashing the inline scripts of every HTML file, plus security and cache headers.

Options:
  --config <file>   ES module whose default export is the options object
                    (default: apache-headers.config.mjs if it exists)
  --site <url>      Public URL of the site (counts as 'self' for absolute URLs)
  --base <path>     Path the site is served under (Astro base; default: path of --site)
  --assets <name>   Hashed assets folder (default: _astro), "false" to skip
  --check           Compute and check only, write nothing
  -h, --help        Show this help
`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      site: { type: 'string' },
      base: { type: 'string' },
      assets: { type: 'string' },
      check: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) { process.stdout.write(HELP); return 0; }
  if (positionals.length > 1) { process.stderr.write(HELP); return 2; }

  const outDir = resolve(positionals[0] ?? 'dist');
  let configPath = values.config ? resolve(values.config) : resolve('apache-headers.config.mjs');
  let options: ApacheHeadersOptions = {};
  if (values.config || existsSync(configPath)) {
    if (!existsSync(configPath)) { process.stderr.write(`Config file not found: ${configPath}\n`); return 2; }
    const mod = (await import(pathToFileURL(configPath).href)) as { default?: ApacheHeadersOptions };
    options = mod.default ?? {};
  } else {
    configPath = '';
  }

  const logger = {
    info: (m: string) => process.stdout.write(`astro-apache-headers: ${m}\n`),
    warn: (m: string) => process.stderr.write(`⚠ ${m}\n`),
    error: (m: string) => process.stderr.write(`✖ ${m}\n`),
  };
  try {
    await generateApacheHeaders({
      outDir,
      options,
      site: values.site,
      base: values.base,
      assetsDir: values.assets === 'false' ? false : (values.assets ?? '_astro'),
      write: !values.check,
      logger,
    });
    return 0;
  } catch (e) {
    if (e instanceof ApacheHeadersError) {
      for (const i of e.issues) logger.error(`[${i.code}] ${i.message}`);
      process.stderr.write(`astro-apache-headers: ${e.issues.length} problem(s), nothing written.\n`);
      return 1;
    }
    process.stderr.write(`astro-apache-headers: ${(e as Error).message}\n`);
    return 1;
  }
}

main().then((code) => { process.exitCode = code; });
