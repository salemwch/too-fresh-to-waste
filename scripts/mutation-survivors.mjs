// Prints the survivors of one Stryker run (scripts/mutate-changed.sh): the
// mutants that Survived or had NoCoverage, in the files and lines that run
// mutated, one per line, or "No surviving mutants.".
//
// Why the filter: Stryker's incremental mode (stryker.config.mjs) writes into
// the JSON report the results it reused from earlier runs, every file ever
// mutated on this machine included. Unfiltered, a run on one service listed
// survivors of files it never touched (store-page-revalidation,
// swagger-document, ...), which reads as this change's survivors.
//
//   node scripts/mutation-survivors.mjs REPORT PATTERN...
//
// PATTERN is what the run handed `stryker run --mutate`: `file` (every line)
// or `file:start-end` (Stryker's line range), relative to the backend app.
//
// Each survivor reads `STATUS file:line:column Mutator: replaced -> replacement`
// (the column and the replaced code when the report carries the source, which
// Stryker's JSON reporter does). Check a survivor by hand with exactly that
// replacement: a line often holds several mutants, and breaking a bigger one
// (a whole condition instead of the comparison inside its callback) kills a
// test the real survivor does not, which reads as Stryker being wrong.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Report keys use forward slashes, relative to the app; patterns may not.
 * @param {string} file
 * @returns {string}
 */
const normalise = file => file.replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * @param {string[]} patterns
 * @returns {Map<string, Array<[number, number]> | null>} file -> its line ranges, null for every line
 */
export function parsePatterns(patterns) {
  /** @type {Map<string, Array<[number, number]> | null>} */
  const byFile = new Map();
  for (const pattern of patterns) {
    const match = /^(.*):(\d+)-(\d+)$/.exec(pattern);
    if (!match) {
      byFile.set(normalise(pattern), null);
      continue;
    }
    const [, path = '', start, end] = match;
    const file = normalise(path);
    const ranges = byFile.get(file);
    if (ranges !== null) {
      byFile.set(file, [...(ranges ?? []), [Number(start), Number(end)]]);
    }
  }
  return byFile;
}

/**
 * The code a mutant replaced, on one line, from the report's copy of the
 * file. Report positions are 1-based; the end column is exclusive.
 * @param {string} source
 * @param {{ start: { line: number, column: number }, end: { line: number, column: number } }} location
 * @returns {string}
 */
export function replacedCode(source, { start, end }) {
  const lines = source.split('\n');
  const span =
    start.line === end.line
      ? (lines[start.line - 1] ?? '').slice(start.column - 1, end.column - 1)
      : [
          (lines[start.line - 1] ?? '').slice(start.column - 1),
          ...lines.slice(start.line, end.line - 1),
          (lines[end.line - 1] ?? '').slice(0, end.column - 1),
        ].join('\n');
  return span.replace(/\s+/g, ' ').trim();
}

/**
 * @param {{ files: Record<string, { source?: string, mutants: Array<{ status: string, mutatorName: string, replacement?: string, location: { start: { line: number, column: number }, end: { line: number, column: number } } }> }> }} report
 * @param {string[]} patterns
 * @returns {string[]}
 */
export function survivorLines(report, patterns) {
  const mutated = parsePatterns(patterns);
  /** @type {string[]} */
  const out = [];
  for (const [key, file] of Object.entries(report.files)) {
    const name = normalise(key);
    if (!mutated.has(name)) continue;
    const ranges = mutated.get(name);
    for (const m of file.mutants) {
      if (m.status !== 'Survived' && m.status !== 'NoCoverage') continue;
      const line = m.location.start.line;
      if (ranges && !ranges.some(([start, end]) => line >= start && line <= end)) continue;
      const replacement = (m.replacement ?? '').slice(0, 80);
      // With the source, the exact place and what was replaced: several
      // mutants share a line, and checking the wrong one by hand misleads.
      out.push(
        file.source === undefined
          ? `${m.status} ${name}:${line} ${m.mutatorName}: ${replacement}`
          : `${m.status} ${name}:${line}:${m.location.start.column} ${m.mutatorName}: ${replacedCode(file.source, m.location).slice(0, 80)} -> ${replacement}`,
      );
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [reportPath = '', ...patterns] = process.argv.slice(2);
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(resolve(reportPath), 'utf8'));
  const report = /** @type {Parameters<typeof survivorLines>[0]} */ (parsed);
  const lines = survivorLines(report, patterns);
  console.log(lines.length ? lines.join('\n') : 'No surviving mutants.');
}
