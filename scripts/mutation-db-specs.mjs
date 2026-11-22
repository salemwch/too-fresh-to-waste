#!/usr/bin/env node
/**
 * The real-MongoDB specs a `STRYKER_SUITE=db` mutation run executes: the
 * integration specs Jest relates to the files being mutated (they import them,
 * directly or through other modules), plus the integration specs the branch
 * itself changed. Run by scripts/mutate-changed.sh, which hands the list to
 * stryker.config.mjs through STRYKER_DB_SPECS.
 *
 * Without it the db run executed every integration suite in its dry run, and
 * Stryker's dry-run limit ran out before a single mutant was tried.
 *
 *   node scripts/mutation-db-specs.mjs <app-dir> <file>...
 *
 * <file> is relative to <app-dir>. Prints one spec per line, relative to
 * <app-dir>; prints nothing when none is related. The branch's changes are
 * read since its merge base with MUTATE_BASE (default origin/master),
 * committed or not, untracked included. Exits 2, having said why, when Jest
 * or git cannot answer: a guessed list would mutate against the wrong specs.
 */

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const INTEGRATION_SPEC = /\.integration\.spec\.ts$/;

/**
 * A path relative to the app, with forward slashes.
 * @param {string} appDir @param {string} path @returns {string}
 */
const toAppPath = (appDir, path) =>
  (isAbsolute(path) ? relative(appDir, path) : path).split(sep).join('/');

/**
 * @param {{ appDir: string, related: string[], changed: string[] }} input
 *   `related`: what `jest --listTests --findRelatedTests` printed (absolute);
 *   `changed`: the files the branch changed, relative to the app.
 * @returns {string[]} integration specs relative to the app, sorted, once each
 */
export function selectDbSpecs({ appDir, related, changed }) {
  const specs = [...related, ...changed]
    .map(path => toAppPath(appDir, path.trim()))
    .filter(path => INTEGRATION_SPEC.test(path));
  return [...new Set(specs)].sort();
}

/**
 * The list as STRYKER_DB_SPECS carries it: one path per line.
 * @param {string | undefined} value @returns {string[]}
 */
export function parseSpecList(value) {
  return (value ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

/** @param {string} cwd @param {string[]} args @returns {string[]} */
const lines = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\n').filter(Boolean);

/** @param {string} appDir @param {string} base @returns {string[]} */
function changedFiles(appDir, base) {
  const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {
    cwd: appDir,
    encoding: 'utf8',
  }).trim();
  return [
    ...lines(appDir, ['diff', '--name-only', '--relative', '--diff-filter=AMR', mergeBase]),
    ...lines(appDir, ['ls-files', '--others', '--exclude-standard']),
  ];
}

/** @param {string} appDir @param {string[]} files @returns {string[]} */
function relatedSpecs(appDir, files) {
  const jest = createRequire(join(appDir, 'package.json')).resolve('jest/bin/jest');
  const out = execFileSync(
    process.execPath,
    [jest, '--config', 'jest-integration.config.js', '--listTests', '--findRelatedTests', ...files],
    { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return out.split('\n').filter(Boolean);
}

/** @param {string[]} args */
function main([appDir = '', ...files]) {
  if (appDir === '' || files.length === 0) {
    process.stderr.write('usage: mutation-db-specs.mjs <app-dir> <file>...\n');
    process.exit(2);
  }
  // An empty MUTATE_BASE means unset, as in mutate-changed.sh.
  const base = process.env.MUTATE_BASE?.trim() ? process.env.MUTATE_BASE : 'origin/master';
  /** @type {string[]} */
  let changed = [];
  /** @type {string[]} */
  let related = [];
  try {
    changed = changedFiles(appDir, base);
  } catch {
    process.stderr.write(
      `mutation-db-specs: no merge base with ${base} (run: git fetch origin master, or set MUTATE_BASE)\n`,
    );
    process.exit(2);
  }
  try {
    related = relatedSpecs(appDir, files);
  } catch (error) {
    process.stderr.write(`mutation-db-specs: jest could not list the related specs\n${error}\n`);
    process.exit(2);
  }
  const specs = selectDbSpecs({ appDir, related, changed });
  process.stdout.write(specs.length > 0 ? `${specs.join('\n')}\n` : '');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2));
}
