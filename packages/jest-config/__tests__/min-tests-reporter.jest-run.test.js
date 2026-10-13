'use strict';

// Runs real Jest with the reporter, because the reporter only matters if Jest
// turns getLastError() into a failed run - the unit tests next door cannot
// show that.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { describe, it } = require('node:test');

const JEST_BIN = require.resolve('jest/bin/jest');
const CONFIG = path.join(__dirname, 'fixtures', 'one-test', 'jest.config.js');

function runJest(minPassedTests, extraArgs = []) {
  const result = spawnSync(process.execPath, [JEST_BIN, '--ci', '--config', CONFIG, ...extraArgs], {
    cwd: path.dirname(CONFIG),
    env: { ...process.env, MIN_PASSED_TESTS: String(minPassedTests) },
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('min-tests-reporter under real Jest', () => {
  it('fails a full run below the floor, with the reason', () => {
    const { status, output } = runJest(2);

    assert.equal(status, 1, output);
    assert.match(output, /1 tests passed, below the floor of 2/);
  });

  it('passes a full run at the floor', () => {
    const { status, output } = runJest(1);

    assert.equal(status, 0, output);
    assert.doesNotMatch(output, /below the floor/);
  });

  it('leaves a run narrowed by a test name alone', () => {
    const { status, output } = runJest(2, ['--testNamePattern', 'one passing']);

    assert.equal(status, 0, output);
  });
});
