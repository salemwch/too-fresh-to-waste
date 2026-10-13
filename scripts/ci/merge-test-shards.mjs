#!/usr/bin/env node
/**
 * Joins the shards of one Jest suite back into one verdict.
 *
 * A sharded suite runs part of its tests per job (`jest --shard=i/n`). Each
 * part on its own cannot apply the workspace's gates: its coverage is partial,
 * so the coverage floor would fail, and its passed-test count is partial, so
 * min-tests-reporter (which leaves shards alone) cannot judge it. This script
 * applies both gates to the whole suite instead:
 *
 * - coverage: the shards' coverage-final.json files are added together and
 *   the totals are compared with the suite's coverageThreshold.global;
 * - test count: the shards' passed tests are summed and compared with the
 *   suite's minPassedTests floor, and no shard may have failed a test.
 *
 * Each shard directory holds coverage-final.json and test-results.json (from
 * `--coverageReporters=json --json --outputFile=...`) and gates.json (the
 * thresholds and floor read from the suite's jest config by the shard job,
 * which has the workspace installed; this script needs no install).
 *
 * Totals follow istanbul's own definitions, so the result is the one an
 * unsharded run reports: statements and functions count entries with a hit,
 * branches count every branch path, and a line counts once, covered when any
 * statement starting on it ran. Percentages are truncated to two decimals, as
 * istanbul does before Jest compares them with the threshold.
 *
 *   node scripts/ci/merge-test-shards.mjs <shards-dir> <expected-shard-count>
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const METRICS = ['statements', 'branches', 'functions', 'lines'];

function addCounts(target, source, file, field) {
  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      const into = target[key];
      if (!Array.isArray(into) || into.length !== value.length) {
        throw new Error(`${file}: branch ${key} has a different shape in two shards`);
      }
      value.forEach((count, i) => {
        into[i] += count;
      });
    } else if (key in target) {
      target[key] += value;
    } else {
      throw new Error(`${file}: ${field} ${key} exists in one shard only`);
    }
  }
}

/** Adds coverage maps together; the same file in two shards has its hits summed. */
export function mergeCoverage(maps) {
  const merged = {};
  for (const map of maps) {
    for (const [file, data] of Object.entries(map)) {
      const existing = merged[file];
      if (existing === undefined) {
        merged[file] = structuredClone(data);
        continue;
      }
      addCounts(existing.s, data.s, file, 'statement');
      addCounts(existing.f, data.f, file, 'function');
      addCounts(existing.b, data.b, file, 'branch');
    }
  }
  return merged;
}

/** istanbul's percent(): truncated, not rounded, to two decimals. */
function percent(covered, total) {
  if (total === 0) return 100;
  return Math.floor((1000 * 100 * covered) / total / 10) / 100;
}

export function summarize(coverage) {
  const totals = Object.fromEntries(METRICS.map(m => [m, { total: 0, covered: 0 }]));
  for (const data of Object.values(coverage)) {
    for (const count of Object.values(data.s)) {
      totals.statements.total += 1;
      if (count > 0) totals.statements.covered += 1;
    }
    for (const count of Object.values(data.f)) {
      totals.functions.total += 1;
      if (count > 0) totals.functions.covered += 1;
    }
    for (const paths of Object.values(data.b)) {
      for (const count of paths) {
        totals.branches.total += 1;
        if (count > 0) totals.branches.covered += 1;
      }
    }
    const lines = new Map();
    for (const [id, count] of Object.entries(data.s)) {
      const location = data.statementMap[id];
      if (location === undefined) continue;
      const line = location.start.line;
      lines.set(line, Math.max(lines.get(line) ?? 0, count));
    }
    for (const count of lines.values()) {
      totals.lines.total += 1;
      if (count > 0) totals.lines.covered += 1;
    }
  }
  for (const metric of METRICS) {
    totals[metric].pct = percent(totals[metric].covered, totals[metric].total);
  }
  return totals;
}

/** Every gate the whole suite fails, as messages; empty when it passes. */
export function judge({ summary, results, gates, expectedShards, foundShards }) {
  const problems = [];
  if (foundShards !== expectedShards) {
    problems.push(`expected ${expectedShards} shards, found ${foundShards}`);
  }
  const failed = results.reduce(
    (sum, r) => sum + r.numFailedTests + r.numRuntimeErrorTestSuites,
    0,
  );
  if (failed > 0) problems.push(`${failed} failed tests or suites across the shards`);
  const passed = results.reduce((sum, r) => sum + r.numPassedTests, 0);
  if (!Number.isInteger(gates.minPassedTests) || gates.minPassedTests < 1) {
    problems.push('the suite registers no minPassedTests floor');
  } else if (passed < gates.minPassedTests) {
    problems.push(`${passed} tests passed, below the floor of ${gates.minPassedTests}`);
  }
  for (const metric of METRICS) {
    const threshold = gates.coverageThreshold?.[metric];
    if (typeof threshold === 'number' && summary[metric].pct < threshold) {
      problems.push(
        `${metric} coverage ${summary[metric].pct}% is below the floor of ${threshold}%`,
      );
    }
  }
  return { problems, passed };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function main() {
  const [dir, expectedArg] = process.argv.slice(2);
  const expectedShards = Number(expectedArg);
  if (!dir || !Number.isInteger(expectedShards) || expectedShards < 1) {
    console.error(
      'Usage: node scripts/ci/merge-test-shards.mjs <shards-dir> <expected-shard-count>',
    );
    process.exit(2);
  }
  const shards = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => join(dir, e.name))
    : [];
  const complete = shards.filter(s =>
    ['coverage-final.json', 'test-results.json', 'gates.json'].every(f => existsSync(join(s, f))),
  );

  const summary = summarize(
    mergeCoverage(complete.map(s => readJson(join(s, 'coverage-final.json')))),
  );
  const results = complete.map(s => readJson(join(s, 'test-results.json')));
  // Every shard reads the same config; the first one's copy is used.
  const gates = complete.length > 0 ? readJson(join(complete[0], 'gates.json')) : {};
  const { problems, passed } = judge({
    summary,
    results,
    gates,
    expectedShards,
    foundShards: complete.length,
  });

  console.log(`shards: ${complete.length}/${expectedShards}, tests passed: ${passed}`);
  for (const metric of METRICS) {
    const { covered, total, pct } = summary[metric];
    console.log(`${metric.padEnd(10)} ${String(pct).padStart(6)}%  (${covered}/${total})`);
  }
  if (problems.length > 0) {
    console.error('\nThe sharded suite fails its gates:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
