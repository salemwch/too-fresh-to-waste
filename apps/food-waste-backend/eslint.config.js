/**
 * NestJS backend ESLint flat config.
 * Extends @foodwaste/eslint-config/flat/nest then adds
 * app-specific module boundary enforcement.
 */
const path = require('path');
const typescriptParser = require('@typescript-eslint/parser');
const importPlugin = require('eslint-plugin-import');
const nestBase = require('@foodwaste/eslint-config/flat/nest');

module.exports = [
  // Ignore patterns
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'build/**',
      '**/*.js',
      'jest*.config.js',
      'webpack*.config.js',
      '**/*.d.ts',
      // Hand-run one-off scripts that predate the release step; the
      // registered migrations in src/database/migrations are linted.
      'scripts/migrations/**',
      '**/seeds/**',
    ],
  },

  // Spread shared NestJS rules
  ...nestBase.map(cfg => ({
    ...cfg,
    languageOptions: {
      ...cfg.languageOptions,
      parserOptions: {
        ...cfg.languageOptions?.parserOptions,
        project: [path.resolve(__dirname, './tsconfig.eslint.json')],
        tsconfigRootDir: __dirname,
        createDefaultProgram: false,
        extraFileExtensions: ['.ts'],
        noWarnOnMultipleProjects: true,
      },
    },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: path.resolve(__dirname, './tsconfig.json'),
        },
        node: true,
      },
    },
  })),

  /*
   * Apply the same rules to scripts/.
   *
   * The shared Nest config scopes itself to `src/**` and `test/**`, so everything
   * under `scripts/` was linted with no rules at all — silently, since ESLint
   * reports no problems rather than "no rules applied". These scripts create
   * indexes and migrate data in production; they warrant the same scrutiny as the
   * application. `scripts/` was outside `check:ts` for the same reason until this
   * change, and that is how an index script that could not compile reached
   * production (commit 73161ed).
   */
  ...nestBase
    .filter(cfg => Array.isArray(cfg.files) && cfg.files.includes('src/**/*.ts'))
    .map(cfg => ({
      ...cfg,
      files: ['scripts/**/*.ts'],
      languageOptions: {
        ...cfg.languageOptions,
        parserOptions: {
          ...cfg.languageOptions?.parserOptions,
          project: [path.resolve(__dirname, './tsconfig.eslint.json')],
          tsconfigRootDir: __dirname,
          createDefaultProgram: false,
          extraFileExtensions: ['.ts'],
          noWarnOnMultipleProjects: true,
        },
      },
    })),

  // These are CLI tools: stdout is their interface, not a debugging leftover.
  {
    files: ['scripts/**/*.ts'],
    rules: { 'no-console': 'off' },
  },

  // ── App-specific: module boundary enforcement ─────────────────────────────
  // Common module should not depend on domain modules
  {
    files: ['src/**/*.ts'],
    plugins: { import: importPlugin },
    rules: {
      /*
       * Catch phantom dependencies — packages imported here but never declared
       * in this app's package.json.
       *
       * The root .npmrc sets node-linker=hoisted (Metro needs a flat tree), so
       * locally every package in the monorepo is visible at the root and an
       * undeclared import resolves fine. The Docker build installs with pnpm's
       * isolated linker, where a package sees only what it declares — so the
       * same import fails there, at deploy time, on a stage that takes minutes
       * to reach.
       *
       * `import/no-unresolved` cannot catch this: under hoisting these DO
       * resolve. This rule checks against package.json instead, which is the
       * only thing that reflects what the isolated linker will actually link.
       *
       * react, @types/react and @types/ms reached production this way.
       */
      'import/no-extraneous-dependencies': [
        'error',
        {
          // Test files may use devDependencies (@nestjs/testing and friends).
          devDependencies: ['**/*.spec.ts', '**/*.test.ts', '**/test/**', '**/__tests__/**'],
          optionalDependencies: false,
          peerDependencies: false,
        },
      ],
      'import/no-restricted-paths': [
        'warn',
        {
          zones: [
            // common → no domain deps
            {
              target: './src/common',
              from: './src/auth',
              message: 'Common must not depend on auth.',
            },
            {
              target: './src/common',
              from: './src/users',
              message: 'Common must not depend on users.',
            },
            {
              target: './src/common',
              from: './src/orders',
              message: 'Common must not depend on orders.',
            },
            {
              target: './src/common',
              from: './src/payments',
              message: 'Common must not depend on payments.',
            },
            {
              target: './src/common',
              from: './src/offers',
              message: 'Common must not depend on offers.',
            },
            {
              target: './src/common',
              from: './src/establishments',
              message: 'Common must not depend on establishments.',
            },
            {
              target: './src/common',
              from: './src/favorites',
              message: 'Common must not depend on favorites.',
            },
            {
              target: './src/common',
              from: './src/reviews',
              message: 'Common must not depend on reviews.',
            },
            {
              target: './src/common',
              from: './src/loyalty',
              message: 'Common must not depend on loyalty.',
            },
            {
              target: './src/common',
              from: './src/donations',
              message: 'Common must not depend on donations.',
            },
            {
              target: './src/common',
              from: './src/inventory',
              message: 'Common must not depend on inventory.',
            },
            {
              target: './src/common',
              from: './src/analytics',
              message: 'Common must not depend on analytics.',
            },
            {
              target: './src/common',
              from: './src/notifications',
              message: 'Common must not depend on notifications.',
            },
            {
              target: './src/common',
              from: './src/moderation',
              message: 'Common must not depend on moderation.',
            },
            {
              target: './src/common',
              from: './src/geolocation',
              message: 'Common must not depend on geolocation.',
            },
            {
              target: './src/common',
              from: './src/search',
              message: 'Common must not depend on search.',
            },
            {
              target: './src/common',
              from: './src/health',
              message: 'Common must not depend on health.',
            },
            {
              target: './src/common',
              from: './src/admin',
              message: 'Common must not depend on admin.',
            },
            // auth → no downstream deps
            {
              target: './src/auth',
              from: './src/orders',
              message: 'Auth must not depend on orders.',
            },
            {
              target: './src/auth',
              from: './src/payments',
              message: 'Auth must not depend on payments.',
            },
            {
              target: './src/auth',
              from: './src/offers',
              message: 'Auth must not depend on offers.',
            },
            {
              target: './src/auth',
              from: './src/establishments',
              message: 'Auth must not depend on establishments.',
            },
            {
              target: './src/auth',
              from: './src/favorites',
              message: 'Auth must not depend on favorites.',
            },
            {
              target: './src/auth',
              from: './src/loyalty',
              message: 'Auth must not depend on loyalty.',
            },
            // users → no downstream deps
            {
              target: './src/users',
              from: './src/orders',
              message: 'Users must not depend on orders.',
            },
            {
              target: './src/users',
              from: './src/payments',
              message: 'Users must not depend on payments.',
            },
            {
              target: './src/users',
              from: './src/offers',
              message: 'Users must not depend on offers.',
            },
            // offers → no orders/payments
            {
              target: './src/offers',
              from: './src/orders',
              message: 'Offers must not depend on orders.',
            },
            {
              target: './src/offers',
              from: './src/payments',
              message: 'Offers must not depend on payments.',
            },
            // orders → no favorites/reviews/loyalty/donations/inventory
            {
              target: './src/orders',
              from: './src/favorites',
              message: 'Orders must not depend on favorites.',
            },
            {
              target: './src/orders',
              from: './src/reviews',
              message: 'Orders must not depend on reviews.',
            },
            {
              target: './src/orders',
              from: './src/loyalty',
              message: 'Orders must not depend on loyalty.',
            },
            {
              target: './src/orders',
              from: './src/donations',
              message: 'Orders must not depend on donations.',
            },
            {
              target: './src/orders',
              from: './src/inventory',
              message: 'Orders must not depend on inventory.',
            },
            // payments → only orders/users/common
            {
              target: './src/payments',
              from: './src/offers',
              message: 'Payments should only depend on orders/users/common.',
            },
            {
              target: './src/payments',
              from: './src/establishments',
              message: 'Payments should only depend on orders/users/common.',
            },
            {
              target: './src/payments',
              from: './src/favorites',
              message: 'Payments should only depend on orders/users/common.',
            },
            {
              target: './src/payments',
              from: './src/loyalty',
              message: 'Payments should only depend on orders/users/common.',
            },
          ],
        },
      ],
    },
  },
];
