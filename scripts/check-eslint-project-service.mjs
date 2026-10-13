#!/usr/bin/env node
/**
 * Fails when one ESLint run could give typescript-eslint two different
 * project-service configurations.
 *
 * ## Why this exists
 *
 * typescript-eslint creates a single project service per process, from the
 * options of the first file it parses, and ignores the options of every file
 * after it (typescript-eslint#10159, open). ESLint reads files concurrently, so
 * which file is first depends on I/O timing and on which files `--cache` lets
 * it skip.
 *
 * The root config gave `packages/*\/scripts/*.mjs` `projectService:
 * { allowDefaultProject }` while src kept `projectService: true`. When the
 * script was parsed first, lint passed; when a .ts file was, the script failed
 * with "was not found by the project service". `--cache` then stored that
 * result and replayed it on every run until the file or the config changed,
 * which is how the pre-push gate kept failing on a file nobody had touched,
 * while CI (no cache, script usually first) passed.
 *
 * ## What it checks
 *
 * For every workspace whose `lint` script runs ESLint (one workspace, one
 * ESLint process), it asks ESLint for the config of each tracked source file
 * and collects what that file would hand the project service: the
 * `projectService` options, `tsconfigRootDir` and `jsDocParsingMode`. More
 * than one distinct value in a workspace fails. A file that would not start
 * the service is skipped: typescript-estree starts it for `projectService`,
 * or for `project` when TYPESCRIPT_ESLINT_PROJECT_SERVICE=true, and the check
 * reads that variable the same way. The raw `tsconfigRootDir` and
 * `jsDocParsingMode` are compared, not their resolved values, so two spellings
 * of the same setting can raise a false alarm, never hide a split.
 *
 * To fix a failure, give the files a tsconfig rather than per-file
 * `allowDefaultProject` (typescript-eslint recommends this:
 * https://typescript-eslint.io/packages/parser/#allowdefaultproject), or set
 * the same options in one block that applies to every file.
 *
 *   node scripts/check-eslint-project-service.mjs
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/** JSON with sorted keys, so two equal option objects compare equal. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * What `createParseSettings` passes to `createProjectService` for this file,
 * or null when it would start none (typescript-estree createParseSettings.js).
 */
function projectServiceKey(parserOptions) {
  const projectService = parserOptions?.projectService;
  const startedByProject =
    Boolean(parserOptions?.project) &&
    projectService !== false &&
    process.env['TYPESCRIPT_ESLINT_PROJECT_SERVICE'] === 'true';
  const startsService =
    projectService !== undefined && projectService !== null && projectService !== false;
  if (!startsService && !startedByProject) return null;
  return stable({
    options: typeof projectService === 'object' ? projectService : {},
    tsconfigRootDir: parserOptions.tsconfigRootDir,
    jsDocParsingMode: parserOptions.jsDocParsingMode,
  });
}

const workspaces = [];
for (const group of ['apps', 'packages']) {
  const dir = join(ROOT, group);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    const manifest = join(dir, name, 'package.json');
    if (!existsSync(manifest)) continue;
    const lint = JSON.parse(readFileSync(manifest, 'utf8')).scripts?.lint ?? '';
    if (/\beslint\b/.test(lint)) workspaces.push(`${group}/${name}`);
  }
}

const findings = [];
/** @type {string[]} */
const counts = [];

for (const workspace of workspaces) {
  const cwd = join(ROOT, workspace);
  const { ESLint } = createRequire(join(cwd, 'package.json'))('eslint');
  const eslint = new ESLint({ cwd });

  const tracked = execFileSync('git', ['ls-files', '-z', '--', workspace], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(file => SOURCE_FILE.test(file));

  /** @type {Map<string, string[]>} key -> example files */
  const seen = new Map();
  let checked = 0;
  for (const file of tracked) {
    const absolute = join(ROOT, file);
    if ((await eslint.isPathIgnored(absolute)) === true) continue;
    const config = await eslint.calculateConfigForFile(absolute);
    const key = projectServiceKey(config?.languageOptions?.parserOptions);
    if (key === null) continue;
    checked += 1;
    const examples = seen.get(key) ?? [];
    if (examples.length < 3) examples.push(file);
    seen.set(key, examples);
  }

  counts.push(`${workspace} ${checked}`);
  if (seen.size > 1) findings.push({ workspace, seen });
}

if (findings.length > 0) {
  console.error(
    'One lint run would give typescript-eslint more than one project-service ' +
      'configuration.\nOnly the first file parsed counts (typescript-eslint#10159), ' +
      'so lint results would depend on file order and on the ESLint cache.\n',
  );
  for (const { workspace, seen } of findings) {
    console.error(`  ${workspace}:`);
    for (const [key, examples] of seen) {
      console.error(`    ${key}`);
      for (const file of examples) console.error(`      e.g. ${file}`);
    }
  }
  console.error(
    '\nGive the outlying files a tsconfig instead of per-block allowDefaultProject, ' +
      'or set the same\nprojectService options in one block that covers every file. ' +
      'See the header of\nscripts/check-eslint-project-service.mjs.\n',
  );
  process.exit(1);
}

console.log(
  'eslint project service: one configuration per lint run ' +
    `(type-aware files per workspace: ${counts.join(', ')})`,
);
