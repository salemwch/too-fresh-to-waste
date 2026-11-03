/**
 * Jest configuration for the Reassure render-performance tests only.
 *
 * Run through `pnpm --filter @foodwaste/mobile test:perf` (scripts/perf-test.js),
 * never directly: Reassure starts Jest with the Node flags its measurements
 * need. See docs/decisions/0004-reassure-render-baselines.md.
 *
 * The normal config ignores these files, so `pnpm test` never runs them.
 */
const base = require('./jest.config');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  testMatch: ['<rootDir>/src/**/__perf__/**/*.perf-test.[jt]s?(x)'],
  testPathIgnorePatterns: ['/node_modules/'],
  setupFiles: [
    ...base.setupFiles,
    // FlashList's own Jest setup: the real list, given a 400x900 layout on
    // mount, so it renders cells instead of nothing.
    '@shopify/flash-list/jestSetup',
    './jest.perf.setup.js',
  ],
  // Its own floor, not the unit suite's: a run that finds fewer perf tests
  // than this (a moved __perf__ folder, a skipped suite) fails instead of
  // comparing nothing. Measured 2026-11-03: 5.
  reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 5 }]],
  coverageThreshold: undefined,
};
