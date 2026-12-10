import { afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const FIXTURE_DIR = join(import.meta.dirname, '../fixtures/site');

const ASTRO_DIR = join(import.meta.dirname, '../../node_modules/astro');

const astroPkg = JSON.parse(
  readFileSync(join(ASTRO_DIR, 'package.json'), 'utf8')
) as { bin: string | { astro: string } };

const ASTRO_BIN = join(
  ASTRO_DIR,
  typeof astroPkg.bin === 'string'
    ? astroPkg.bin
    : astroPkg.bin.astro
);

export interface FixtureBuild {
  outDir: string;
  status: number | null;
  output: string;
}

// Keep temporary build directories on the same filesystem
// as the fixture to avoid EXDEV errors on Windows.
const temporaryDirs = new Set<string>();

afterAll(() => {
  for (const dir of temporaryDirs) {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });

    temporaryDirs.delete(dir);
  }
});

/** Builds the fixture site with `astro build`, exactly as a user would. */
export function buildFixture(
  options: Record<string, unknown> = {},
  env: Record<string, string> = {}
): FixtureBuild {
  const outDir = mkdtempSync(
    join(dirname(FIXTURE_DIR), '.aah-astro-')
  );

  temporaryDirs.add(outDir);

  const r = spawnSync(process.execPath, [ASTRO_BIN, 'build'], {
    cwd: FIXTURE_DIR,
    encoding: 'utf8',
    env: {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: '1',
      NO_COLOR: '1',
      AAH_OUT_DIR: outDir,
      AAH_OPTIONS: JSON.stringify(options),
      ...env,
    },
  });

  return {
    outDir,
    status: r.status,
    output: `${r.stdout}\n${r.stderr}${r.error ? `\n${r.error.message}` : ''}`,
  };
}

let astroCheck: string | undefined | null = null;

/**
 * Astro refuses to start on a Node version it does not support. Returns that message once,
 * so that tests can fail with one clear explanation instead of nine unrelated assertions.
 */
export function astroNodeProblem(): string | undefined {
  if (astroCheck !== null) return astroCheck;

  const r = spawnSync(process.execPath, [ASTRO_BIN, '--version'], {
    cwd: FIXTURE_DIR,
    encoding: 'utf8',
    env: {
      ...process.env,
      ASTRO_TELEMETRY_DISABLED: '1',
      NO_COLOR: '1',
    },
  });

  const out = `${r.stdout}\n${r.stderr}`;

  astroCheck = /not supported by Astro/i.test(out)
    ? `The test site uses Astro ${(JSON.parse(readFileSync(join(ASTRO_DIR, 'package.json'), 'utf8')) as { version: string }).version}, which does not run on Node ${process.version}:${out.replace(/\s+/g, ' ')}Upgrade Node, then run the tests again. (This is a requirement of Astro, not of astro-apache-headers.)`
    : undefined;

  return astroCheck;
}
