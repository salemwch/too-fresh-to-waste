const nestBase = require('@foodwaste/jest-config/nestjs');

/** @type {import('jest').Config} */
module.exports = {
  ...nestBase,
  displayName: 'backend',
  // `test/` holds cross-cutting suites that belong to no single module (the
  // authorization matrix). It is excluded from tsconfig.build.json, so nothing
  // there ships. E2E runs from its own config and is unaffected.
  roots: ['<rootDir>/src', '<rootDir>/test'],
  moduleNameMapper: {
    ...nestBase.moduleNameMapper,
    // csv-writer has no types — shim provided by the backend
    'csv-writer': '<rootDir>/src/common/types/csv-writer.shim.ts',
  },
  setupFilesAfterEnv: [],

  // Integration suites need a live MongoDB replica set and run from
  // jest-integration.config.js (`pnpm test:db`). Excluding them here keeps
  // `pnpm test` runnable without Docker instead of failing on connection.
  testPathIgnorePatterns: ['/node_modules/', '\\.integration\\.spec\\.ts$'],
  testTimeout: 10_000,

  /*
   * Test code is not code under test. Jest leaves out only the files its own
   * run executes as tests, so this run counted every `*.integration.spec.ts`
   * (which only test:db runs) as uncovered source: about half the total
   * before 2026-11-12, and every real-MongoDB test added lowered the unit
   * coverage. Helpers under `__tests__` go with them.
   */
  collectCoverageFrom: [
    ...nestBase.collectCoverageFrom,
    '!src/**/*.spec.ts',
    '!src/**/__tests__/**',
  ],

  /*
   * Coverage floor, not a coverage target.
   *
   * The shared base sets 70%. Actual was ~19% across 1423 passing tests, so
   * `test:ci` failed on every run whether or not anything was broken. That is
   * the same dead-gate problem as the always-failing `pnpm audit --recursive`
   * recorded in docs/decisions/dependency-history.md: a check that cannot pass stops
   * being read, and real failures hide inside the expected noise.
   *
   * Set just below current so a drop is caught while a green run stays green.
   * Raise as suites are added; 70% in the shared base stays the destination.
   * Measured 2026-10-13: 25.77 / 19.27 / 25.38 / 18.18 (stmts / branches /
   * lines / funcs), 2,871 tests passed.
   *
   * Functions lowered 18 -> 15 on 2026-11-03 (owner decision). CI's sharded
   * gate (`unit (backend)`, merge-test-shards.mjs) runs only when every unit job
   * passes, and the mobile and shared jobs failed for unrelated reasons, so the
   * gate was skipped while functions fell to 15.84% (2026-11-02, 5,292 tests)
   * and 15.78% (2026-11-03, 5,309). The code added in that time, the
   * notification engine first, is tested by the real-MongoDB integration
   * suite, which this unit floor does not count. Raise it again from here.
   *
   * Raised 2026-11-12 once test files left the count (collectCoverageFrom
   * above): measured 49.40 / 27.91 / 48.55 / 32.80 (stmts / branches / lines /
   * funcs), 6,544 tests passed, against 25.64 / 24.47 / 25.07 / 15.29 with
   * them counted.
   */
  coverageThreshold: {
    global: {
      statements: 49,
      branches: 27,
      lines: 48,
      functions: 32,
    },
  },

  /*
   * Fails a full run that passed fewer than this many tests (audit F-15): a
   * broken testMatch or a skipped suite otherwise stays green. A ratchet, like
   * the coverage floor: raise it as tests are added; lower it only in the
   * change that removes tests on purpose. See
   * packages/jest-config/min-tests-reporter.js.
   */
  reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 5383 }]],
};
