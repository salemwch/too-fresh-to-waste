/**
 * Jest configuration for the Next.js web app.
 * next/jest handles SWC transpilation, CSS/image mocking, and module aliases.
 */
const nextJest = require('next/jest');
const nextBase = require('@foodwaste/jest-config/next');

const createJestConfig = nextJest({ dir: './' });

/** @type {import('jest').Config} */
const customConfig = {
  ...nextBase,
  displayName: 'web',

  // Adds jest-dom's DOM matchers (toBeInTheDocument, etc.) to `expect`.
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],

  /*
   * Playwright specs live in tests/visual and import @playwright/test, which is
   * not a Jest runner. Without this Jest collects them and every suite fails to
   * run - the two frameworks share the .spec.ts suffix.
   *
   * No <rootDir> here: on Windows Jest reads the backslash before ".worktrees"
   * in a checkout under C:/WFA/.worktrees as escaping the dot, so a
   * <rootDir> pattern never matched there and every Playwright spec ran as a
   * failing Jest suite.
   */
  testPathIgnorePatterns: ['/apps/web/tests/visual/', '/node_modules/', '/apps/web/[.]next/'],

  /*
   * Coverage floor, not a coverage target.
   *
   * The shared base sets 70% globally. Web collects coverage from all of
   * src/**, and has 6 test suites against it, so actual coverage is ~2%. The
   * threshold could therefore never pass: `test:ci` failed on every run even
   * with all 108 tests green, which makes the CI signal unreadable — the same
   * failure mode as the always-failing `pnpm audit --recursive` gate recorded
   * in docs/decisions/dependency-history.md.
   *
   * Set just below current so it catches a regression rather than reporting a
   * permanent one. Raise it as suites are added; it is meant to ratchet, and
   * the 70% in the shared base stays the destination.
   * Measured 2026-10-13: 16.00 / 12.39 / 16.01 / 9.60 (stmts / branches /
   * lines / funcs), 1,448 tests passed in 56 suites.
   */
  coverageThreshold: {
    global: {
      statements: 15,
      branches: 12,
      lines: 15,
      functions: 9,
    },
  },

  /*
   * Fails a full run that passed fewer than this many tests (audit F-15): a
   * broken testMatch or a skipped suite otherwise stays green. A ratchet, like
   * the coverage floor: raise it as tests are added; lower it only in the
   * change that removes tests on purpose. See
   * packages/jest-config/min-tests-reporter.js.
   */
  reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 2435 }]],
};

/*
 * next-intl 4.x is ESM-only (`"type": "module"`, no CJS build), so importing it
 * in a test throws `SyntaxError: Unexpected token 'export'` under Jest's CJS
 * runtime. next/jest only ever *appends* to transformIgnorePatterns — a config
 * can add ignores but cannot lift one — so the resolved config is patched here
 * instead. Everything outside next-intl / use-intl stays untransformed exactly
 * as before.
 */
module.exports = async () => {
  const config = await createJestConfig(customConfig)();

  config.transformIgnorePatterns = [
    '/node_modules/(?!(next-intl|use-intl|intl-messageformat|@formatjs)/)',
    '^.+\\.module\\.(css|sass|scss)$',
  ];

  return config;
};
