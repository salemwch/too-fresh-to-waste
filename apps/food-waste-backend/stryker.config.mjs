// Mutation testing (StrykerJS): proves a test fails when the code it guards
// breaks, instead of each change hand-mutating, running and restoring files.
// Run through `pnpm mutate:changed` (only the files this branch changed);
// a whole-repo run is hours on this codebase and is not what it is for.
//
// STRYKER_SUITE=db mutates against the real-MongoDB suites instead of the unit
// ones: one runner at a time, because the suites share the local replica set.
// It runs only the specs listed in STRYKER_DB_SPECS, which mutate-changed.sh
// fills from scripts/mutation-db-specs.mjs (the integration specs related to
// the mutated files): the whole integration suite outran the dry-run limit.
// Docs: https://stryker-mutator.io/docs/stryker-js/configuration/
import { createRequire } from 'node:module';

import { parseSpecList } from '../../scripts/mutation-db-specs.mjs';

const db = process.env.STRYKER_SUITE === 'db';

function dbJestConfig() {
  const specs = parseSpecList(process.env.STRYKER_DB_SPECS);
  if (specs.length === 0) {
    throw new Error('STRYKER_SUITE=db needs STRYKER_DB_SPECS (run it through pnpm mutate:changed)');
  }
  const integration = createRequire(import.meta.url)('./jest-integration.config.js');
  return {
    ...integration,
    testMatch: specs.map(spec => `**/${spec}`),
    // The floor reporter counts the whole suite; a slice of it always fails it.
    reporters: ['default'],
  };
}

export default {
  packageManager: 'pnpm',
  testRunner: 'jest',
  jest: db
    ? // The listed specs are already the related ones.
      { projectType: 'custom', config: dbJestConfig(), enableFindRelatedTests: false }
    : { projectType: 'custom', configFile: 'jest.config.js', enableFindRelatedTests: true },
  checkers: ['typescript'],
  tsconfigFile: 'tsconfig.json',
  typescriptChecker: { prioritizePerformanceOverAccuracy: true },
  coverageAnalysis: 'perTest',
  concurrency: db ? 1 : '50%',
  timeoutMS: db ? 60_000 : 10_000,
  // A dry run of a few dozen real-MongoDB suites one at a time is minutes.
  ...(db ? { dryRunTimeoutMinutes: 30 } : {}),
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
