const base = require('@foodwaste/jest-config/base');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  displayName: 'shared',
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],

  /*
   * What is measured. Excluded only where a percentage would describe nothing:
   * - barrels (`index.ts`) only re-export;
   * - `types/generated` is openapi-typescript output, type declarations only;
   * - `enums` are value declarations with no branches or functions. Importing
   *   one marks it "covered" without testing anything, which is coverage that
   *   only looks like coverage (.claude/rules/adversarial-review.md, lens 4).
   *   Their contract is enforced by the type-check in every consuming app.
   */
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/__tests__/**',
    '!src/**/index.ts',
    '!src/types/generated/**',
    '!src/enums/**',
  ],

  /*
   * Two tiers, because one global number cannot say what matters.
   *
   * Tier 1, per file, 100%: the logic web, mobile and backend all execute -
   * the delivery-fee bands and driver/platform split (money), the password
   * policy (security), date, order and API helpers. A glob key applies to
   * every matching file on its own, so one well-tested file cannot hide an
   * untested one, and a new file here must arrive with its tests. A branch
   * that is unreachable by construction takes `istanbul ignore` with the
   * reason beside it (see deliveryFee.ts), never a lower number.
   *
   * Tier 2, global floor: everything else, mostly zod schemas and constants.
   * Matched tier-1 files are subtracted from it (Jest coverageThreshold docs).
   * Most of those schemas have no consumer in any app today, so testing them
   * would buy coverage of dead code; the floor sits just below the measured
   * value so a drop fails while a green run stays green, like the backend's.
   * Measured 2026-10-12: 5.62 / 5.12 / 16.66 / 5.73 (stmts / branches / funcs
   * / lines). Raise it as code is tested or removed. 80% is the destination.
   */
  coverageThreshold: {
    './src/utils/**/*.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
    './src/validation/**/*.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
    global: { statements: 5, branches: 5, functions: 16, lines: 5 },
  },

  /*
   * Fails a full run that passed fewer than this many tests (audit F-15): a
   * broken testMatch or a skipped suite otherwise stays green. A ratchet, like
   * the coverage floor: raise it as tests are added; lower it only in the
   * change that removes tests on purpose. See
   * packages/jest-config/min-tests-reporter.js.
   * Measured 2026-10-13: 726.
   */
  reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 726 }]],
};
