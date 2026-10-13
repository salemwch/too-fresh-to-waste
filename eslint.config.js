/**
 * Root monorepo ESLint config (flat, ESLint 9).
 *
 * Covers apps/mobile and packages/shared|ui. apps/food-waste-backend and
 * apps/web carry their own eslint.config.js - flat config does not cascade
 * from parent directories the way .eslintrc did, so each workspace that runs
 * its own lint needs its own entry point.
 *
 * The shared presets in packages/eslint-config are still authored in the
 * legacy format and are consumed here through FlatCompat rather than being
 * rewritten. That is deliberate: those files carry a lot of rule-by-rule
 * reasoning in comments, and a hand-port is exactly the kind of change that
 * silently drops a rule. FlatCompat is ESLint's own migration bridge and
 * preserves them verbatim.
 */
'use strict';

const path = require('node:path');
const js = require('@eslint/js');
const { FlatCompat } = require('@eslint/eslintrc');
const globals = require('globals');

const compat = new FlatCompat({
  baseDirectory: __dirname,
  recommendedConfig: js.configs.recommended,
  allConfig: js.configs.all,
});

module.exports = [
  // `ignorePatterns` has no flat equivalent; a top-level `ignores` object is it.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/*.config.js',
      '**/babel.config.js',
      '**/metro.config.js',
      '**/android/**',
      '**/ios/**',
      // has its own eslint.config.js
      'apps/food-waste-backend/**',
      // has its own eslint.config.js
      'apps/web/**',
      // has its own eslint.config.js
      'apps/mobile/**',
      // generated declaration files
      '**/*.d.ts',
      // compiled JS artifacts sitting in src (they belong in dist)
      'packages/shared/src/**/*.js',
    ],
  },

  ...compat.extends('@foodwaste/eslint-config/react-native'),

  {
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: __dirname,
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: [
            path.join(__dirname, 'packages/shared/tsconfig.json'),
            path.join(__dirname, 'packages/ui/tsconfig.json'),
          ],
        },
      },
    },
  },

  // packages/shared - relax strict-boolean-expressions (cross-platform patterns)
  {
    files: ['packages/shared/**/*'],
    rules: {
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/strict-boolean-expressions': 'off',
    },
  },

  /*
   * Standalone Node scripts. They get type information from their own
   * `scripts/tsconfig.json`, so every type-aware rule runs on them exactly as
   * on src.
   *
   * This block must not set `parserOptions.projectService`. typescript-eslint
   * creates one project service per lint run, from the options of the first
   * file it parses (typescript-eslint#10159). These scripts used to carry
   * `allowDefaultProject` here while src carried plain `projectService: true`,
   * so `pnpm lint` passed when the script was parsed first and failed with
   * "was not found by the project service" when a .ts file was, and `--cache`
   * kept replaying the failure. scripts/check-eslint-project-service.mjs fails
   * CI if two files in one lint run see different project-service options.
   *
   * Console output is the point of a CLI script, so no-console is turned off
   * here. Root scripts are linted by `pnpm lint:scripts` (CI verify), with
   * type information from scripts/tsconfig.json.
   */
  {
    files: ['scripts/**/*.js'],
    languageOptions: { globals: globals.node },
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.{mjs,cjs}'],
    languageOptions: {
      globals: globals.node,
      sourceType: 'module',
    },
    rules: {
      'no-console': 'off',
      // node:test's describe/it/test return promises the runner itself awaits;
      // typescript-eslint documents allowing them by name for exactly this.
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['describe', 'it', 'test'] },
          ],
        },
      ],
    },
  },

  // CommonJS scripts (.cjs, and .js under the root, whose package.json has no
  // "type": "module"): require() is how they import.
  {
    files: ['**/*.cjs', 'scripts/**/*.js'],
    languageOptions: { sourceType: 'commonjs' },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
];
