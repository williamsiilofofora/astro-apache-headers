/**
 * astro-apache-headers — Astro integration.
 *
 *   import apacheHeaders from 'astro-apache-headers';
 *   export default defineConfig({ integrations: [apacheHeaders()] });
 */
import { fileURLToPath } from 'node:url';
import type { AstroConfig, AstroIntegration } from 'astro';
import { ApacheHeadersError, generateApacheHeaders, type GenerateResult } from './generate.js';
import { resolveOptions, type ApacheHeadersOptions } from './options.js';

export type IntegrationOptions = ApacheHeadersOptions & {
  /** Called after a successful generation, e.g. to log or archive the policy. */
  onGenerated?: (result: GenerateResult) => void | Promise<void>;
};

export default function apacheHeaders(options: IntegrationOptions = {}): AstroIntegration {
  const { onGenerated, ...headerOptions } = options;
  // Validate options as soon as the config is loaded, not after a full build.
  const resolved = resolveOptions(headerOptions);
  let config: AstroConfig | undefined;
  let buildOutput: 'static' | 'server' = 'static';

  return {
    name: 'astro-apache-headers',
    hooks: {
      'astro:config:done': ({ config: c, logger, ...rest }) => {
        config = c;
        const bo = (rest as { buildOutput?: 'static' | 'server' }).buildOutput;
        if (bo) buildOutput = bo;
        const security = (c as { security?: { csp?: unknown } }).security;
        if (resolved.csp && security?.csp) {
          logger.warn(
            "Astro's security.csp is enabled too: pages will carry a <meta> CSP in addition to the HTTP header, and the browser enforces both. " +
              'Keep only one (recommended: remove security.csp, the header can also protect against framing).',
          );
        }
      },
      'astro:build:done': async ({ dir, logger }) => {
        if (buildOutput === 'server') {
          const msg =
            'this project renders pages on demand (output: "server" or server islands/routes). Only prerendered HTML can be hashed, ' +
            'so inline scripts of on-demand pages would be blocked. astro-apache-headers targets fully static sites.';
          if (resolved.strict) throw new Error(`astro-apache-headers: ${msg}`);
          logger.warn(`${msg} Skipping.`);
          return;
        }
        const assetsPrefix = config?.build.assetsPrefix;
        try {
          const result = await generateApacheHeaders({
            outDir: fileURLToPath(dir),
            options: headerOptions,
            site: config?.site,
            base: config?.base,
            assetsDir: assetsPrefix ? false : (config?.build.assets ?? '_astro'),
            logger,
          });
          if (assetsPrefix) logger.info('build.assetsPrefix is set: hashed assets are served from elsewhere, no immutable caching rule written.');
          await onGenerated?.(result);
        } catch (e) {
          if (e instanceof ApacheHeadersError) {
            for (const i of e.issues) logger.error(`[${i.code}] ${i.message}`);
            throw new Error(`astro-apache-headers: ${e.issues.length} problem(s) found, build stopped (strict mode). See the messages above.`);
          }
          throw e;
        }
      },
    },
  };
}

export { apacheHeaders };
export { generateApacheHeaders, ApacheHeadersError, VERSION } from './generate.js';
export type { GenerateInput, GenerateResult, Logger, WrittenFile } from './generate.js';
export type {
  ApacheHeadersOptions, CspOptions, CspDirectiveValue, HstsOptions, CacheOptions, PermissionsPolicy, HashAlgorithm,
} from './options.js';
export { DEFAULT_CSP_DIRECTIVES, DEFAULT_PERMISSIONS_POLICY, OptionsError } from './options.js';
export type { Issue } from './csp.js';
export { BEGIN_MARKER, END_MARKER } from './htaccess.js';
