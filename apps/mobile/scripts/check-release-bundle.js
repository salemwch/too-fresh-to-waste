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
 * It also reads the bundle's source map and fails if a module that was cut out
 * for size is back (EXCLUDED below). Each one is kept out by a resolver rule, a
 * Babel plugin or a package entry point, and each could return silently with a
 * dependency upgrade or a config refactor.
 *
 *   pnpm --filter @foodwaste/mobile check:release-bundle
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const appRoot = path.resolve(__dirname, '..');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfa-release-bundle-'));

/** Modules the release bundle must not contain, and what keeps each one out. */
const EXCLUDED = [
  {
    pattern: /\/node_modules\/zod\//,
    keptOutBy: 'packages/shared/src/index.native.ts (no schemas for React Native)',
  },
  {
    pattern: /\/packages\/shared\/src\/schemas\//,
    keptOutBy: 'packages/shared/src/index.native.ts',
  },
  {
    pattern: /\/@sentry\/conventions\/dist\/attributes\./,
    keptOutBy: 'babel/inline-sentry-conventions.js',
  },
  {
    pattern: /\/react-hook-form\/dist\/index\.cjs\.js$/,
    keptOutBy: 'metro.config.js isReactHookFormRequest',
  },
  {
    pattern: /\/@react-native-vector-icons\/ionicons\/glyphmaps\//,
    keptOutBy: 'metro.config.js isIoniconsGlyphMap',
  },
];

/** Every source module the bundle carries, from Metro's sectioned source map. */
function bundledModules(mapPath) {
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const sections = map.sections ?? [{ map }];
  return sections
    .flatMap(section => section.map.sources ?? [])
    .map(source => source.split(path.win32.sep).join('/'));
}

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
      '--sourcemap-output',
      path.join(outDir, 'index.android.bundle.map'),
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
    const modules = bundledModules(path.join(outDir, 'index.android.bundle.map'));
    const back = EXCLUDED.flatMap(({ pattern, keptOutBy }) =>
      modules.filter(m => pattern.test(m)).map(m => `  ${m}\n    (kept out by ${keptOutBy})`),
    );
    const size = fs.statSync(path.join(outDir, 'index.android.bundle')).size;
    if (modules.length < 500) {
      // A map that lists almost nothing cannot prove anything is absent.
      console.error(
        `[check:release-bundle] FAIL: the source map lists only ${modules.length} modules.`,
      );
      process.exitCode = 1;
    } else if (back.length > 0) {
      console.error(
        `[check:release-bundle] FAIL: modules cut out for size are back in the bundle:\n${back.join('\n')}`,
      );
      process.exitCode = 1;
    } else {
      console.log(
        `[check:release-bundle] PASS: ${(size / 1024 / 1024).toFixed(2)} MB, ${modules.length} modules, ` +
          `none of the ${EXCLUDED.length} excluded ones`,
      );
    }
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
