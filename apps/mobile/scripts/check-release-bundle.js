#!/usr/bin/env node
/**
 * Builds the Android release JS bundle the way Gradle's
 * `createBundle<Flavor>ReleaseJsAndAssets` does (Metro, NODE_ENV=production,
 * --dev false, minified), into a temporary folder, and fails if Metro fails.
 *
 * Jest does not cover this: it transforms code with its own resolver and loads
 * a package's CommonJS build, while Metro takes the ESM build and runs it
 * through the app's Babel config. zod 4's `export * as core` passed every test
 * and broke `bundleProductionRelease` (2026-10-27).
 *
 *   pnpm --filter @foodwaste/mobile check:release-bundle
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const appRoot = path.resolve(__dirname, '..');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfa-release-bundle-'));

try {
  const result = spawnSync(
    'npx',
    [
      'react-native',
      'bundle',
      '--platform',
      'android',
      '--dev',
      'false',
      '--minify',
      'true',
      '--entry-file',
      'index.js',
      '--bundle-output',
      path.join(outDir, 'index.android.bundle'),
      '--assets-dest',
      path.join(outDir, 'res'),
      '--reset-cache',
    ],
    {
      cwd: appRoot,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, NODE_ENV: 'production' },
    },
  );
  if (result.status !== 0) {
    console.error('[check:release-bundle] FAIL: Metro could not build the release bundle.');
    process.exitCode = result.status ?? 1;
  } else {
    const size = fs.statSync(path.join(outDir, 'index.android.bundle')).size;
    console.log(`[check:release-bundle] PASS: ${(size / 1024 / 1024).toFixed(2)} MB`);
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
