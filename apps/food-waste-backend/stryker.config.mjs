// Mutation testing (StrykerJS): proves a test fails when the code it guards
// breaks, instead of each change hand-mutating, running and restoring files.
// Run through `pnpm mutate:changed` (only the files this branch changed);
// a whole-repo run is hours on this codebase and is not what it is for.
//
// STRYKER_SUITE=db mutates against the real-MongoDB suites instead of the unit
// ones: one runner at a time, because the suites share the local replica set.
// Docs: https://stryker-mutator.io/docs/stryker-js/configuration/
const db = process.env.STRYKER_SUITE === 'db';

export default {
  packageManager: 'pnpm',
  testRunner: 'jest',
  jest: {
    projectType: 'custom',
    configFile: db ? 'jest-integration.config.js' : 'jest.config.js',
    enableFindRelatedTests: true,
  },
  checkers: ['typescript'],
  tsconfigFile: 'tsconfig.json',
  typescriptChecker: { prioritizePerformanceOverAccuracy: true },
  coverageAnalysis: 'perTest',
  concurrency: db ? 1 : '50%',
  timeoutMS: db ? 60_000 : 10_000,
  reporters: ['clear-text', 'json'],
  // One report per run: two runs at once (two agents) must not read each other's.
  jsonReporter: { fileName: process.env.STRYKER_REPORT ?? 'reports/mutation/mutation.json' },
  clearTextReporter: { allowColor: false, logTests: false, reportScoreTable: true },
  incremental: true,
  incrementalFile: `reports/stryker-incremental-${db ? 'db' : 'unit'}.json`,
  tempDirName: '.stryker-tmp',
  ignorePatterns: ['dist', 'coverage', 'reports', 'logs'],
  thresholds: { high: 80, low: 60, break: null },
};
