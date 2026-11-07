/**
 * Jest configuration for the React Native mobile app.
 * @see https://reactnative.dev/docs/testing-overview
 */
const rnBase = require('@foodwaste/jest-config/react-native');

/** @type {import('jest').Config} */
module.exports = {
  ...rnBase,
  // Native module mocks required before any test file loads
  setupFiles: ['./jest.setup.js'],

  // Reassure render-performance tests run only under `test:perf`
  // (jest.perf.config.js, docs/decisions/0004), never in the unit run.
  testPathIgnorePatterns: ['/node_modules/', '/__perf__/', '\\.perf-test\\.[jt]sx?$'],

  /*
   * Coverage floor, not a coverage target.
   *
   * The shared base sets 70%. Actual was ~21% across 1032 passing tests, so
   * `test:ci` failed on every run regardless of whether anything was broken —
   * a gate that always fails is one nobody reads, and it hid real regressions
   * behind expected noise.
   *
   * Set just below current so a drop is caught while a green run stays green.
   * Raise as suites are added; 70% in the shared base stays the destination.
   * Measured 2026-10-13: 42.16 / 39.27 / 41.85 / 37.02 (stmts / branches /
   * lines / funcs), 2,839 tests passed.
   */
  coverageThreshold: {
    global: {
      statements: 42,
      branches: 39,
      lines: 41,
      functions: 37,
    },
  },

  /*
   * Fails a full run that passed fewer than this many tests (audit F-15): a
   * broken testMatch or a skipped suite otherwise stays green. A ratchet, like
   * the coverage floor: raise it as tests are added; lower it only in the
   * change that removes tests on purpose. See
   * packages/jest-config/min-tests-reporter.js.
   */
  reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 3163 }]],

  /*
   * The react-native preset resolves packages through their `browser` field,
   * which for `yaml` points at an ESM build Jest cannot parse. `yaml` is
   * reached only by src/__tests__/metroSentryResolver.test.ts, which loads the
   * real metro.config.js (metro-config → cosmiconfig → yaml). Map it back to
   * the package's own CJS `main` - same library, same version, different
   * module format - so the guard test exercises the genuine config instead of
   * a mock of it.
   */
  moduleNameMapper: {
    /*
     * MUST stay above the rnBase spread. Jest matches moduleNameMapper keys in
     * insertion order, and the shared config maps `.svg` through the same
     * binary-asset pattern as `.png`, to a module that exports `''`.
     *
     * That is correct for an image source and wrong for an SVG: with
     * react-native-svg-transformer an `.svg` import is a React *component*, so
     * `''` makes every render of one throw "Element type is invalid". Category
     * icons are SVG components, so they need a component stub.
     */
    '\\.svg$': '<rootDir>/jest.svgStub.js',
    ...rnBase.moduleNameMapper,
    '^yaml$': '<rootDir>/../../node_modules/yaml/dist/index.js',
  },
};
