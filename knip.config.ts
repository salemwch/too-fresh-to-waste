import type { KnipConfig } from 'knip';

/*
 * tslib is invisible to knip by construction, and removing it takes production
 * down. packages/tsconfig/base.json sets `"importHelpers": true`, which every
 * workspace inherits, so tsc injects `require("tslib")` at EMIT time. Knip
 * reads source, where nothing ever writes that import - so it reports the
 * dependency as unused and is wrong every single time.
 *
 * This is not hypothetical. 5e9d4ad deleted it on exactly that advice and
 * broke the Render build (TS2354, "module 'tslib' cannot be found"), fixed in
 * 349cca26. It stayed green locally because tslib was still reachable through
 * a dev-only chain ending in @unrs/resolver-binding-wasm32-wasi - an optional,
 * platform-specific binary that installs on Windows and not on Alpine.
 *
 * Both packages/shared/dist and apps/food-waste-backend/dist carry the runtime
 * require, so this is a production dependency, not a build-time one.
 *
 * Re-check only if `importHelpers` is turned off in packages/tsconfig/base.json.
 * Until then, a report of "tslib is unused" is a knip limitation, not a finding.
 */
const TSLIB_IGNORE = 'tslib';

/*
 * ESLint plugins reached through FlatCompat.
 *
 * The flat configs consume the shared presets and eslint-config-next by name -
 * `compat.extends('@foodwaste/eslint-config/react-native')` - because those
 * configs are still authored in the legacy format. Knip resolves static
 * imports, not config strings, so every plugin they pull in reads as an unused
 * devDependency.
 *
 * Deleting any of these breaks `pnpm lint` immediately, so the check that they
 * are genuinely needed is the lint run itself.
 */
const FLAT_COMPAT_ESLINT_PLUGINS = [
  '@foodwaste/eslint-config',
  '@typescript-eslint/eslint-plugin',
  '@typescript-eslint/parser',
  'eslint-config-prettier',
  'eslint-plugin-prettier',
  'eslint-plugin-react',
  'eslint-plugin-react-hooks',
  'eslint-plugin-react-native',
];

const config: KnipConfig = {
  // ─── Binaries available via devDependencies but unresolvable in pnpm
  // hoisted monorepo, or installed globally / via npx on CI/servers.
  // `audit-ci` and `powershell` are NOT listed: knip resolves the first from
  // packages/shared's devDependency and treats the `npx `-prefixed call as
  // satisfied, and recognises the second as a system binary. Re-adding them
  // only produces a "remove from ignoreBinaries" hint.
  // `adb` (Android SDK) and `maestro` (CLI 2.11.0, installed per machine) are
  // spawned by apps/mobile/scripts/device-pass.mjs.
  ignoreBinaries: ['pm2', 'dot', 'gradlew', 'pod', 'fastlane', 'semgrep', 'adb', 'maestro'],

  ignoreDependencies: [
    ...FLAT_COMPAT_ESLINT_PLUGINS,
    // Global, not per-workspace: six workspaces inherit importHelpers and any
    // new one will too, so scoping this would just be a list to forget to
    // update. See the note above TSLIB_IGNORE.
    TSLIB_IGNORE,
    '@react-native/eslint-config',
    '@types/multer',
    '@foodwaste/jest-config',
    '@foodwaste/tsconfig',
  ],

  workspaces: {
    // ─── Root ────────────────────────────────────────────────────────────────
    '.': {
      entry: ['turbo.json'],
      project: ['*.{ts,js,cjs,mjs}'],
      // `test:scripts` runs node --test, so knip's `node` plugin treats
      // scripts/__tests__ as test entries.
      node: { entry: ['scripts/__tests__/*.test.mjs'] },
      // The k6 suites run inside the k6 binary, not Node: their k6/* imports
      // resolve only there. A root node --test script makes the node plugin
      // claim every *.test.js, so they are excluded from analysis outright.
      ignore: ['tests/k6/**'],
      // Imported by nothing, on purpose: a root devDependency is what pnpm
      // resolves an unconstrained `@babel/core` peer to. Without it, Stryker's
      // Babel 8 became that peer for the Jest tooling and mobile's globalSetup
      // failed ("loadPartialConfig expects a callback"). See the 2026-10-25
      // Babel entry in docs/decisions/dependency-history.md.
      ignoreDependencies: ['@babel/core'],
    },

    // ─── Backend (NestJS) ────────────────────────────────────────────────────
    'apps/food-waste-backend': {
      entry: [
        'src/main.ts',
        'src/app.module.ts',
        // NestJS auto-discovers these via decorators — not statically imported
        'src/**/*.module.ts',
        'src/**/*.controller.ts',
        'src/**/*.service.ts',
        'src/**/*.guard.ts',
        'src/**/*.interceptor.ts',
        'src/**/*.middleware.ts',
        'src/**/*.decorator.ts',
        'src/**/*.schema.ts',
        'src/**/*.strategie.ts',
        'src/**/*.processor.ts',
        'src/**/*.listener.ts',
        'src/**/*.filter.ts',
        'src/**/*.task.ts',
        'src/**/*.presenter.ts',
        'src/**/*.mapper.ts',
        'src/**/*.adapter.ts',
        'src/**/*.util.ts',
        'src/**/*.constant.ts',
        'src/**/*.constants.ts',
        'src/**/*.config.ts',
        'src/**/*.interface.ts',
        'src/**/*.events.ts',
        'src/**/*.types.ts',
        'src/seeds/**/*.ts',
      ],
      project: ['src/**/*.ts'],
      jest: {
        config: ['jest.config.js'],
        entry: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'test/**/*.ts'],
      },
    },

    // ─── Mobile (React Native) ──────────────────────────────────────────────
    'apps/mobile': {
      entry: [
        'src/App.tsx',
        'src/**/types/*.ts',
        // App.tsx defers these behind `require(...) as typeof import(...)` so the
        // work lands after first paint. Knip resolves imports statically and does
        // not follow a runtime require, so every export in them reads as unused —
        // they are entry points in practice. Deleting on that signal would strip
        // the offline write-queue handlers out of a shipping app.
        'src/services/offlineHandlers.ts',
        'src/services/NotificationService.ts',
        'src/utils/offlineManager.ts',
        'src/utils/nativeModuleLogger.ts',
        // index.js loads this via dynamic require() inside a __DEV__ guard.
        'src/dev/devSession.ts',
      ],
      project: ['src/**/*.{ts,tsx}'],
      ignoreDependencies: [
        // Named in eslint.legacy.cjs's extends/plugins, which FlatCompat reads
        // as config strings. The rest of that preset's plugins are covered by
        // FLAT_COMPAT_ESLINT_PLUGINS in the global list above.
        'eslint-plugin-react-native-a11y',
        // Required, but only node_modules imports it: react-native-svg 15.15
        // (resolveAssetUri) and @react-native-vector-icons/common 12.4 (dynamic
        // font loading) import `@react-native/assets-registry/registry` without
        // declaring it, and React Native 0.87 stopped installing it (c691ea49).
        // This direct dependency is what puts it in the tree, so removing it
        // breaks asset resolution in the bundle. Re-check when either library
        // declares it.
        '@react-native/assets-registry',
        // src/__tests__/metroSentryCoreDedupe.test.ts resolves @sentry/core
        // through @sentry/react-native on purpose, to prove Metro bundles the
        // one copy Sentry uses. Declaring it here would add the second copy
        // that test exists to catch.
        '@sentry/core',
      ],
      jest: {
        // The perf config's setupFiles (jest.perf.setup.js) load the render probe.
        config: ['jest.config.js', 'jest.perf.config.js'],
        entry: [
          'src/**/*.test.{ts,tsx}',
          'src/**/*.spec.{ts,tsx}',
          // Reassure render baselines, run by `test:perf` through
          // jest.perf.config.js (docs/decisions/0004).
          'src/**/__perf__/*.perf-test.tsx',
        ],
      },
    },

    // ─── Web (Next.js) ──────────────────────────────────────────────────────
    'apps/web': {
      entry: [
        'src/app/**/layout.tsx',
        'src/app/**/page.tsx',
        'src/app/**/not-found.tsx',
        // Declared here rather than through the jest plugin: apps/web/jest.config.js
        // calls next/jest, which resolves relative to process.cwd() and throws
        // "Couldn't find any pages or app directory" when knip loads it from the
        // repo root. The plugin then contributes nothing, and every test file
        // gets reported as unused — along with the testing-library packages only
        // those files import.
        //
        // No src/**/*.spec.{ts,tsx} entry: the app has no .spec files, and an
        // entry pattern matching nothing is itself reported as a config hint.
        'src/**/*.test.{ts,tsx}',
      ],
      // .css is listed so knip follows `import './globals.css'` rather than
      // reporting the extension as excluded on every run.
      project: ['src/**/*.{ts,tsx}', 'src/**/*.css'],
      next: true,
      // Turn the plugin off rather than let it throw the error described above.
      // Left on, every run prints "ERROR: Error loading apps/web/jest.config.js"
      // and exits non-zero, which is what a CI gate reads as a failure.
      jest: false,
      ignoreDependencies: [
        /*
         * eslint-config-next and eslint-plugin-jsx-a11y are deliberately NOT
         * listed here. Under Next 15 they were reached through
         * compat.extends(...) config strings, which knip cannot resolve. Next
         * 16 ships eslint-config-next as native flat config, so
         * eslint.config.mjs now imports both statically and knip follows them
         * on its own - keeping the ignores would just hide a real removal.
         */
        // jest-environment-jsdom is not listed: test files now carry an
        // `@jest-environment jsdom` docblock, which knip reads, so an ignore
        // here only drew a "remove from ignoreDependencies" hint.
        // Side-effect import in jest.setup.ts (`import '@testing-library/jest-dom'`)
        // augments Jest's expect with DOM matchers. Knip cannot trace bare imports.
        '@testing-library/jest-dom',
      ],
    },

    // ─── Shared package (library — consumed by all workspaces) ─────────────
    'packages/shared': {
      // All source files are potential library entry points — consumed externally
      // via @foodwaste/shared imports in apps. Knip v6 doesn't cross-trace
      // workspace consumption, so we declare the full src as entry to avoid
      // false "unused file" positives.
      entry: ['src/**/*.ts'],
      project: ['src/**/*.ts'],
    },

    // ─── UI package (library — consumed by web) ──────────────────────────
    'packages/ui': {
      entry: ['src/**/*.{ts,tsx}'],
      project: ['src/**/*.{ts,tsx}'],
    },

    // ─── Email templates (react-email) ──────────────────────────────────────
    'packages/email-templates': {
      entry: ['src/**/*.{ts,tsx}'],
      project: ['src/**/*.{ts,tsx}'],
      ignoreDependencies: [
        // Inferred by knip's react-email plugin from the `email dev` preview
        // script. It is an internal dependency of react-email@3.0.6, never
        // imported by our source, so declaring it directly would pin a version
        // of somebody else's private module.
        '@react-email/preview-server',
      ],
    },

    // ─── Shared Jest presets ────────────────────────────────────────────────
    'packages/jest-config': {
      node: { entry: ['__tests__/*.test.js'] },
      // Loaded by path (`jest --config`) from min-tests-reporter.jest-run.test.js,
      // never imported, so knip cannot trace them.
      entry: ['__tests__/fixtures/**/*.js'],
    },

    // ─── Shared ESLint presets ──────────────────────────────────────────────
    // ─── Shared tsconfig presets (JSON only — no source) ────────────────────
    'packages/tsconfig': {
      ignoreDependencies: [
        // nextjs.json declares `"plugins": [{ "name": "next" }]` — a TypeScript
        // language-service plugin that the CONSUMING app resolves. This package
        // ships JSON presets and has no node_modules of its own.
        'next',
      ],
    },
  },
};

export default config;
