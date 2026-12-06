// Fixture site. The integration is imported by package name (self-reference),
// so the test exercises the built package exactly as users get it.
import { defineConfig } from 'astro/config';
import apacheHeaders from 'astro-apache-headers';

const extra = process.env.AAH_OPTIONS ? JSON.parse(process.env.AAH_OPTIONS) : {};

export default defineConfig({
  site: 'https://example.com',
  trailingSlash: 'always',
  build: { format: 'directory', inlineStylesheets: 'never' },
  outDir: process.env.AAH_OUT_DIR || './dist',
  integrations: [apacheHeaders({ ...extra })],
  devToolbar: { enabled: false },
  // Lets a test turn on Astro's own <meta> CSP to check the warning.
  ...(process.env.AAH_ASTRO_CSP ? { security: { csp: true } } : {}),
  telemetry: false,
});
