// Unit tests for scripts/ci/merge-test-shards.mjs, the gate that judges a
// sharded Jest suite as a whole. The equivalence with an unsharded run is
// checked separately, against the real backend suite (see the commit).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { judge, mergeCoverage, summarize } from '../ci/merge-test-shards.mjs';

/** One file: statements on lines 1, 1 and 2; one function; one if/else. */
const file = ({ s = [0, 0, 0], f = [0], b = [0, 0] } = {}) => ({
  path: '/src/a.ts',
  statementMap: {
    0: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
    1: { start: { line: 1, column: 6 }, end: { line: 1, column: 9 } },
    2: { start: { line: 2, column: 0 }, end: { line: 2, column: 5 } },
  },
  fnMap: { 0: { name: 'a' } },
  branchMap: { 0: { type: 'if' } },
  s: { 0: s[0], 1: s[1], 2: s[2] },
  f: { 0: f[0] },
  b: { 0: [...b] },
});

const results = (passed, failed = 0) => ({
  numPassedTests: passed,
  numFailedTests: failed,
  numRuntimeErrorTestSuites: 0,
});

describe('mergeCoverage and summarize', () => {
  it('adds the hits of the same file across shards', () => {
    const merged = mergeCoverage([
      { a: file({ s: [1, 0, 0], b: [1, 0] }) },
      { a: file({ s: [0, 0, 2], f: [3], b: [0, 1] }) },
    ]);

    assert.deepEqual(merged.a.s, { 0: 1, 1: 0, 2: 2 });
    assert.deepEqual(merged.a.f, { 0: 3 });
    assert.deepEqual(merged.a.b, { 0: [1, 1] });
  });

  it('counts a line once, covered when any statement on it ran', () => {
    const summary = summarize({ a: file({ s: [0, 4, 0] }) });

    // Line 1 holds statements 0 and 1 (one ran); line 2 holds statement 2.
    assert.deepEqual(summary.lines, { total: 2, covered: 1, pct: 50 });
    assert.deepEqual(summary.statements, { total: 3, covered: 1, pct: 33.33 });
    assert.deepEqual(summary.branches, { total: 2, covered: 0, pct: 0 });
  });

  it('truncates percentages to two decimals, as istanbul does', () => {
    // 2 of 3 is 66.666...: istanbul reports 66.66, not 66.67.
    assert.equal(summarize({ a: file({ s: [1, 0, 1] }) }).statements.pct, 66.66);
  });

  it('treats an empty metric as fully covered', () => {
    assert.equal(summarize({}).branches.pct, 100);
  });

  it('does not change the shard maps it merges', () => {
    const first = { a: file({ s: [1, 0, 0] }) };
    mergeCoverage([first, { a: file({ s: [1, 0, 0] }) }]);

    assert.equal(first.a.s[0], 1);
  });

  it('refuses shards whose maps for a file disagree', () => {
    const other = file();
    other.b = { 0: [0, 0, 0] };

    assert.throws(() => mergeCoverage([{ a: file() }, { a: other }]), /different shape/);
  });
});

describe('judge', () => {
  const full = summarize({ a: file({ s: [1, 1, 1], f: [1], b: [1, 1] }) });
  const gates = {
    minPassedTests: 10,
    coverageThreshold: { statements: 50, branches: 50, functions: 50, lines: 50 },
  };
  const base = { summary: full, gates, expectedShards: 2, foundShards: 2 };

  it('passes a complete, green suite at its floors', () => {
    const { problems, passed } = judge({ ...base, results: [results(6), results(4)] });

    assert.deepEqual(problems, []);
    assert.equal(passed, 10);
  });

  it('fails when the summed passed tests are below the floor', () => {
    const { problems } = judge({ ...base, results: [results(6), results(3)] });

    assert.match(problems.join(), /9 tests passed, below the floor of 10/);
  });

  it('fails when a shard is missing, even if the rest pass', () => {
    const { problems } = judge({ ...base, foundShards: 1, results: [results(10)] });

    assert.match(problems.join(), /expected 2 shards, found 1/);
  });

  it('fails when any shard failed a test', () => {
    const { problems } = judge({ ...base, results: [results(10), results(0, 1)] });

    assert.match(problems.join(), /1 failed tests or suites/);
  });

  it('fails each coverage metric below its floor', () => {
    const low = summarize({ a: file() });
    const { problems } = judge({ ...base, summary: low, results: [results(5), results(5)] });

    for (const metric of ['statements', 'branches', 'functions', 'lines']) {
      assert.match(problems.join(), new RegExp(`${metric} coverage 0% is below the floor`));
    }
  });

  it('fails a suite that registers no floor', () => {
    const { problems } = judge({
      ...base,
      gates: { coverageThreshold: {} },
      results: [results(5), results(5)],
    });

    assert.match(problems.join(), /no minPassedTests floor/);
  });
});
