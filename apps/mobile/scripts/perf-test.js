#!/usr/bin/env node
/**
 * test:perf - Reassure render baselines for the mobile app.
 * See docs/decisions/0004-reassure-render-baselines.md.
 *
 *   pnpm --filter @foodwaste/mobile test:perf --baseline
 *     Runs the perf tests and records .reassure/baseline.perf. Do this on the
 *     code you want to compare against (master, or before your change).
 *
 *   pnpm --filter @foodwaste/mobile test:perf
 *     Runs them again, compares with the baseline, and exits 1 when any test's
 *     render count went up, a test from the baseline is missing, or a test's
 *     render count differs between its own runs. Durations are printed by
 *     Reassure and never fail the run: on a desktop they move with whatever
 *     else the machine is doing, while a render count is a property of the code.
 *
 * Reassure writes everything under apps/mobile/.reassure (gitignored): the
 * baseline belongs to the machine that recorded it.
 */
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MOBILE_ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.join(MOBILE_ROOT, '.reassure');
const BASELINE_FILE = path.join(RESULTS_DIR, 'baseline.perf');
const CURRENT_FILE = path.join(RESULTS_DIR, 'current.perf');
const COMPARE_FILE = path.join(RESULTS_DIR, 'output.json');

const isBaseline = process.argv.slice(2).includes('--baseline');

function fail(message) {
  console.error(`\ntest:perf FAILED - ${message}\n`);
  process.exit(1);
}

/** The `.perf` file is JSON lines: a metadata header, then one entry per test. */
function readEntries(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line))
    .filter(entry => typeof entry.name === 'string');
}

/** A render count that changes between runs of the same test cannot gate anything. */
function unstableCounts(file) {
  return readEntries(file).filter(
    entry => Array.isArray(entry.counts) && new Set(entry.counts).size > 1,
  );
}

if (!isBaseline && !fs.existsSync(BASELINE_FILE)) {
  fail(
    'no baseline. Record one on the code to compare against:\n' +
      '  pnpm --filter @foodwaste/mobile test:perf --baseline',
  );
}

// A stale comparison from an earlier run must never be read as this run's.
fs.rmSync(COMPARE_FILE, { force: true });

const reassureBin = require.resolve('reassure/bin/reassure');
const run = spawnSync(process.execPath, [reassureBin, ...(isBaseline ? ['--baseline'] : [])], {
  cwd: MOBILE_ROOT,
  stdio: 'inherit',
  env: {
    ...process.env,
    // Replaces Reassure's default Jest arguments: the perf config picks the
    // files (src/**/__perf__/*.perf-test.tsx) and adds the perf-only setup.
    TEST_RUNNER_ARGS: '--runInBand --config jest.perf.config.js',
  },
});
if (run.status !== 0) fail(`Reassure exited with ${run.status}.`);

const measuredFile = isBaseline ? BASELINE_FILE : CURRENT_FILE;
const unstable = unstableCounts(measuredFile);
if (unstable.length > 0) {
  fail(
    'render counts differ between runs of the same test:\n' +
      unstable.map(entry => `  ${entry.name}: ${entry.counts.join(', ')}`).join('\n'),
  );
}

if (isBaseline) {
  console.log(`test:perf baseline recorded: ${path.relative(process.cwd(), BASELINE_FILE)}`);
  process.exit(0);
}

if (!fs.existsSync(COMPARE_FILE)) fail('Reassure wrote no comparison (.reassure/output.json).');
const result = JSON.parse(fs.readFileSync(COMPARE_FILE, 'utf8'));

const problems = [];
for (const error of result.errors ?? []) problems.push(`Reassure error: ${error}`);

const countsUp = (result.countChanged ?? []).filter(entry => entry.countDiff > 0);
for (const entry of countsUp) {
  problems.push(`${entry.name}: ${entry.baseline.meanCount} -> ${entry.current.meanCount} renders`);
}

for (const entry of result.removed ?? []) {
  problems.push(
    `${entry.name}: in the baseline but not measured now. If the test was ` +
      'removed or renamed on purpose, re-record the baseline.',
  );
}

const countsDown = (result.countChanged ?? []).filter(entry => entry.countDiff < 0);
for (const entry of countsDown) {
  console.log(
    `Fewer renders: ${entry.name}: ${entry.baseline.meanCount} -> ${entry.current.meanCount}. ` +
      'Re-record the baseline to hold the gain.',
  );
}
for (const entry of result.added ?? []) {
  console.log(`New perf test, not compared yet: ${entry.name}. Re-record the baseline.`);
}

if (problems.length > 0) fail(`render count regression:\n  ${problems.join('\n  ')}`);

console.log('test:perf passed: no render count went up (durations are informational).');
