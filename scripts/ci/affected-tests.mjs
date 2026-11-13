#!/usr/bin/env node
/**
 * The files a pull request's backend test run starts from, for
 * `jest --findRelatedTests`: Jest then runs every test that imports one of
 * them, directly or through other modules.
 *
 * Two kinds of file go in:
 *
 * - every TypeScript file the pull request changed in the app (deletions left
 *   out: a test still importing a deleted file fails check:ts in `verify`);
 * - every test or test helper that reads files, runs a command or walks the
 *   source tree, whatever changed. No import leads to what such a test reads
 *   (a registration-chain check scanning every controller, a parity check
 *   reading another app's messages), so the import graph alone would never
 *   select it. They are cheap, and they are where this repo's chains are
 *   checked.
 *
 * A file outside src/ and test/ (config, manifest, Dockerfile) never reaches
 * this script: plan.sh runs every suite for those.
 *
 *   node scripts/ci/affected-tests.mjs <app-dir> [base]
 *
 * Prints the paths relative to <app-dir>, space-separated. `base` defaults to
 * HEAD^1, the first parent of the merge commit GitHub checks out for a pull
 * request, which is the base branch it merges into.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A call that reaches past the import graph: the file system or a process. */
export const READS_OUTSIDE_IMPORTS =
  /\b(readFileSync|readdirSync|readFile|globSync|execSync|execFileSync|spawnSync)\b|from 'ts-morph'/;

/** Tests and the helpers only tests import. */
const TEST_SUPPORT = /\.spec\.ts$|(^|\/)__tests__\/|^test\//;

/**
 * Helpers that read only a file under packages/, which runs every suite when
 * it changes (plan.sh). Starting from them would select every HTTP spec.
 * test/helpers/api-contract.ts reads packages/shared/openapi.json.
 */
export const READS_ONLY_PACKAGES = new Set(['test/helpers/api-contract.ts']);

/**
 * @param {{ changed: string[], files: string[], read: (path: string) => string }} input
 * @returns {string[]}
 */
export function select({ changed, files, read }) {
  const always = files.filter(
    path =>
      TEST_SUPPORT.test(path) &&
      !READS_ONLY_PACKAGES.has(path) &&
      READS_OUTSIDE_IMPORTS.test(read(path)),
  );
  const sources = changed.filter(path => path.endsWith('.ts'));
  return [...new Set([...sources, ...always])].sort();
}

/** @param {string} cwd @param {string[]} args */
const lines = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\n').filter(Boolean);

/** @param {string[]} args */
function main([appDir = '', base = 'HEAD^1']) {
  if (appDir === '') {
    throw new Error('usage: affected-tests.mjs <app-dir> [base]');
  }
  const selected = select({
    changed: lines(appDir, ['diff', '--name-only', '--diff-filter=d', '--relative', base, 'HEAD']),
    files: lines(appDir, ['ls-files', '--', 'src', 'test']),
    read: path => readFileSync(join(appDir, path), 'utf8'),
  });
  process.stdout.write(`${selected.join(' ')}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2));
}
