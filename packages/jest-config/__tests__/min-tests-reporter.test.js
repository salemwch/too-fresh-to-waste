'use strict';

// node:test, not Jest: this package configures Jest and has no Jest of its
// own, and the reporter is plain CommonJS with no transform to run.
const assert = require('node:assert/strict');
const { describe, it, beforeEach, afterEach } = require('node:test');

const MinTestsReporter = require('../min-tests-reporter');

/** A full run, as `jest --ci` with no arguments produces it. */
const FULL_RUN = Object.freeze({
  testPathPattern: '',
  nonFlagArgs: [],
  testNamePattern: undefined,
  onlyChanged: false,
  changedSince: undefined,
  lastCommit: false,
  findRelatedTests: false,
  onlyFailures: false,
  shard: undefined,
  selectProjects: undefined,
  watch: false,
  watchAll: false,
});

const results = overrides => ({
  numPassedTests: 100,
  numFailedTests: 0,
  numRuntimeErrorTestSuites: 0,
  runExecError: undefined,
  ...overrides,
});

describe('MinTestsReporter', () => {
  let written;
  let originalWrite;

  beforeEach(() => {
    written = '';
    originalWrite = process.stderr.write;
    process.stderr.write = chunk => {
      written += String(chunk);
      return true;
    };
  });

  afterEach(() => {
    process.stderr.write = originalWrite;
  });

  it('fails a full run that passed fewer tests than the floor, and says why', () => {
    const reporter = new MinTestsReporter(FULL_RUN, { minPassedTests: 101 });

    reporter.onRunComplete(new Set(), results({ numPassedTests: 100 }));

    const error = reporter.getLastError();
    assert.ok(error instanceof Error);
    assert.match(error.message, /100 tests passed, below the floor of 101/);
    assert.match(written, /below the floor of 101/);
  });

  it('passes a full run exactly at the floor', () => {
    const reporter = new MinTestsReporter(FULL_RUN, { minPassedTests: 100 });

    reporter.onRunComplete(new Set(), results({ numPassedTests: 100 }));

    assert.equal(reporter.getLastError(), undefined);
    assert.equal(written, '');
  });

  it('counts passed tests, so skipped suites do not satisfy the floor', () => {
    const reporter = new MinTestsReporter(FULL_RUN, { minPassedTests: 100 });

    // 10 passed, 500 skipped: numTotalTests would be 510.
    reporter.onRunComplete(new Set(), results({ numPassedTests: 10, numPendingTests: 500 }));

    assert.ok(reporter.getLastError() instanceof Error);
  });

  for (const [why, overrides] of [
    ['a path pattern', { testPathPattern: 'auth' }],
    ['a Jest 30 path pattern', { testPathPatterns: { patterns: ['auth'] } }],
    ['a path argument', { nonFlagArgs: ['src/auth'] }],
    ['a test name pattern', { testNamePattern: 'login' }],
    ['--onlyChanged', { onlyChanged: true }],
    ['--changedSince', { changedSince: 'master' }],
    ['--lastCommit', { lastCommit: true }],
    ['--findRelatedTests', { findRelatedTests: true }],
    ['--onlyFailures', { onlyFailures: true }],
    ['a shard', { shard: { shardIndex: 1, shardCount: 2 } }],
    ['selected projects', { selectProjects: ['web'] }],
    ['watch mode', { watch: true }],
    ['watch-all mode', { watchAll: true }],
  ]) {
    it(`leaves a run narrowed by ${why} alone`, () => {
      const reporter = new MinTestsReporter({ ...FULL_RUN, ...overrides }, { minPassedTests: 100 });

      reporter.onRunComplete(new Set(), results({ numPassedTests: 1 }));

      assert.equal(reporter.getLastError(), undefined);
    });
  }

  for (const [why, overrides] of [
    ['failed tests', { numFailedTests: 1 }],
    ['a suite that failed to run', { numRuntimeErrorTestSuites: 1 }],
    ['an execution error', { runExecError: { message: 'boom' } }],
    ['a snapshot failure', { snapshot: { failure: true } }],
  ]) {
    it(`adds nothing to a run that already failed with ${why}`, () => {
      const reporter = new MinTestsReporter(FULL_RUN, { minPassedTests: 100 });

      reporter.onRunComplete(new Set(), results({ numPassedTests: 1, ...overrides }));

      assert.equal(reporter.getLastError(), undefined);
      assert.equal(written, '');
    });
  }

  it('treats an empty Jest 30 pattern list as a full run', () => {
    const reporter = new MinTestsReporter(
      { ...FULL_RUN, testPathPatterns: { patterns: [] } },
      { minPassedTests: 100 },
    );

    reporter.onRunComplete(new Set(), results({ numPassedTests: 1 }));

    assert.ok(reporter.getLastError() instanceof Error);
  });

  it('clears an earlier failure when a later run reaches the floor', () => {
    const reporter = new MinTestsReporter(FULL_RUN, { minPassedTests: 100 });

    reporter.onRunComplete(new Set(), results({ numPassedTests: 1 }));
    reporter.onRunComplete(new Set(), results({ numPassedTests: 100 }));

    assert.equal(reporter.getLastError(), undefined);
  });

  for (const bad of [undefined, 0, -5, 1.5, '100', null]) {
    it(`refuses a floor of ${String(bad)}`, () => {
      assert.throws(
        () => new MinTestsReporter(FULL_RUN, { minPassedTests: bad }),
        /minPassedTests must be a positive integer/,
      );
    });
  }

  it('refuses missing options', () => {
    assert.throws(() => new MinTestsReporter(FULL_RUN, undefined), /positive integer/);
  });
});
