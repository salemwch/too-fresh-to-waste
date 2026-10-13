/**
 * Fails a full Jest run that passed fewer tests than the workspace's floor.
 *
 * Why (audit F-15): a run that finds fewer tests than it should is green. A
 * `testMatch` or `roots` change, a moved folder, or a suite turned into
 * `describe.skip` drops tests silently, and coverage thresholds catch it only
 * when the lost tests happened to carry the covered lines. Counting passed
 * tests catches it directly.
 *
 * The floor is a ratchet, like the coverage thresholds: set at the measured
 * count. Raise it when tests are added. Lower it only in the change that
 * deliberately removes tests, so the removal is visible in review.
 *
 * Only a full run is checked. A run narrowed by a path, a test name, changed
 * files, a shard or watch mode is supposed to run fewer tests, so it is left
 * alone. A run whose tests or snapshots already failed is also left alone, so
 * its real failure is the only message. (A coverage-threshold failure is
 * reported by Jest's coverage reporter and is not visible here, so a run that
 * loses tests and coverage prints both.)
 *
 * Not seen as narrowing, so they hit the floor: overriding test selection on
 * the command line (`--testMatch`, `--testRegex`, `--roots`). And
 * `--reporters` on the command line replaces the config's reporters, which
 * removes this check for that run.
 *
 * Jest marks the run failed when a reporter's `getLastError()` returns an
 * error (`@jest/core` ReporterDispatcher.hasErrors). Jest does not print that
 * error, so the reporter writes its own message, as the coverage threshold
 * reporter does.
 *
 * Usage, in a workspace's jest config:
 *   reporters: ['default', ['@foodwaste/jest-config/min-tests-reporter', { minPassedTests: 1234 }]]
 */
'use strict';

/**
 * The fields of Jest's GlobalConfig that narrow a run. `testPathPattern` is
 * Jest 29's string; Jest 30 replaced it with `testPathPatterns`, an object
 * holding `patterns`. Typed here rather than
 * imported, because this package does not depend on @jest/types.
 * @typedef {{
 *   testPathPattern?: string,
 *   testPathPatterns?: { patterns?: string[] },
 *   nonFlagArgs?: string[],
 *   testNamePattern?: string,
 *   onlyChanged?: boolean,
 *   changedSince?: string,
 *   lastCommit?: boolean,
 *   findRelatedTests?: boolean,
 *   onlyFailures?: boolean,
 *   shard?: unknown,
 *   selectProjects?: string[],
 *   watch?: boolean,
 *   watchAll?: boolean,
 * }} RunScope
 */

/**
 * The fields of Jest's AggregatedResult this reporter reads.
 * @typedef {{
 *   numPassedTests: number,
 *   numFailedTests: number,
 *   numRuntimeErrorTestSuites: number,
 *   runExecError?: unknown,
 *   snapshot?: { failure?: boolean },
 * }} RunResults
 */

/**
 * @param {RunScope} config
 * @returns {string | null} why the run is narrowed, or null for a full run
 */
function narrowedBy(config) {
  if (config.testPathPattern) return 'a test path pattern';
  const jest30Patterns = config.testPathPatterns && config.testPathPatterns.patterns;
  if (jest30Patterns && jest30Patterns.length > 0) return 'a test path pattern';
  if (config.nonFlagArgs && config.nonFlagArgs.length > 0) return 'a test path';
  if (config.testNamePattern) return 'a test name pattern';
  if (config.onlyChanged || config.changedSince || config.lastCommit) return 'changed files';
  if (config.findRelatedTests) return 'related tests';
  if (config.onlyFailures) return 'previous failures';
  if (config.shard) return 'a shard';
  if (config.selectProjects && config.selectProjects.length > 0) return 'selected projects';
  if (config.watch || config.watchAll) return 'watch mode';
  return null;
}

class MinTestsReporter {
  /**
   * @param {RunScope} globalConfig
   * @param {{ minPassedTests?: unknown }} options
   */
  constructor(globalConfig, options) {
    const min = options && options.minPassedTests;
    if (!Number.isInteger(min) || min < 1) {
      throw new Error(
        `min-tests-reporter: minPassedTests must be a positive integer, got ${String(min)}`,
      );
    }
    this._globalConfig = globalConfig;
    this._minPassedTests = min;
    /** @type {Error | undefined} */
    this._error = undefined;
  }

  /**
   * @param {unknown} _contexts
   * @param {RunResults} results
   */
  onRunComplete(_contexts, results) {
    this._error = undefined;
    if (narrowedBy(this._globalConfig) !== null) return;
    const alreadyFailed =
      results.numFailedTests > 0 ||
      results.numRuntimeErrorTestSuites > 0 ||
      Boolean(results.runExecError) ||
      Boolean(results.snapshot && results.snapshot.failure);
    if (alreadyFailed) return;

    if (results.numPassedTests < this._minPassedTests) {
      const message =
        `Jest: ${results.numPassedTests} tests passed, below the floor of ` +
        `${this._minPassedTests} (minPassedTests in this workspace's jest config). ` +
        'Tests stopped running: check testMatch, roots and skipped suites. ' +
        'If tests were removed on purpose, lower the floor in the same change.';
      process.stderr.write(`\n${message}\n`);
      this._error = new Error(message);
    }
  }

  getLastError() {
    return this._error;
  }
}

module.exports = MinTestsReporter;
module.exports.narrowedBy = narrowedBy;
