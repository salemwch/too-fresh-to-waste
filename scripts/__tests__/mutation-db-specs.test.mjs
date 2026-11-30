// Tests for scripts/mutation-db-specs.mjs, which picks the real-MongoDB specs a
// `STRYKER_SUITE=db` mutation run executes, and for the Stryker config that
// runs only those. Before it, the db run executed every integration suite in
// its dry run and hit Stryker's 5-minute dry-run limit before mutating
// anything. A spec left out here is a mutant nothing tries to kill, so the
// cases check what stays in, including against the real backend.
// Before anything spawns a process: see git-isolation.mjs.
import './git-isolation.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseSpecList, selectDbSpecs } from '../mutation-db-specs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, '../mutation-db-specs.mjs');
const BACKEND = resolve(HERE, '../../apps/food-waste-backend');

describe('selectDbSpecs', () => {
  it('keeps the integration specs Jest relates to the files, relative to the app', () => {
    const picked = selectDbSpecs({
      appDir: BACKEND,
      related: [
        join(BACKEND, 'src', 'orders', '__tests__', 'b.integration.spec.ts'),
        join(BACKEND, 'src', 'admin', '__tests__', 'a.integration.spec.ts'),
      ],
      changed: [],
    });

    assert.deepEqual(picked, [
      'src/admin/__tests__/a.integration.spec.ts',
      'src/orders/__tests__/b.integration.spec.ts',
    ]);
  });

  it('leaves out a unit spec, whatever Jest lists', () => {
    const picked = selectDbSpecs({
      appDir: BACKEND,
      related: [join(BACKEND, 'src', 'a', 'a.service.spec.ts')],
      changed: ['src/a/__tests__/a.spec.ts', 'src/a/a.service.ts'],
    });

    assert.deepEqual(picked, []);
  });

  it('adds the integration specs the branch changed, once each', () => {
    const picked = selectDbSpecs({
      appDir: BACKEND,
      related: [join(BACKEND, 'src', 'a', '__tests__', 'a.integration.spec.ts')],
      changed: ['src/a/__tests__/a.integration.spec.ts', 'src/z/__tests__/z.integration.spec.ts'],
    });

    assert.deepEqual(picked, [
      'src/a/__tests__/a.integration.spec.ts',
      'src/z/__tests__/z.integration.spec.ts',
    ]);
  });

  it('answers nothing when nothing is related and no spec changed', () => {
    assert.deepEqual(selectDbSpecs({ appDir: BACKEND, related: [], changed: [] }), []);
  });
});

describe('parseSpecList', () => {
  it('reads the list the shell exports, one path per line, blanks dropped', () => {
    assert.deepEqual(parseSpecList('src/a.integration.spec.ts\n\nsrc/b.integration.spec.ts\n'), [
      'src/a.integration.spec.ts',
      'src/b.integration.spec.ts',
    ]);
    assert.deepEqual(parseSpecList(undefined), []);
  });
});

describe('the command, against the real backend', () => {
  it('lists the HTTP spec of a service it imports, and no unit spec', () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, BACKEND, 'src/establishments/establishments.service.ts'],
      { encoding: 'utf8', env: { ...process.env, MUTATE_BASE: 'HEAD' } },
    );

    assert.equal(result.status, 0, result.stderr);
    const specs = result.stdout.split('\n').filter(Boolean);
    // Committed and untouched by this branch: only the import graph selects it.
    assert.ok(
      specs.includes(
        'src/establishments/__tests__/establishment-list-visibility.integration.spec.ts',
      ),
      result.stdout,
    );
    assert.ok(
      specs.every(path => path.endsWith('.integration.spec.ts')),
      result.stdout,
    );
  });
});

const CONFIG_URL = pathToFileURL(join(BACKEND, 'stryker.config.mjs')).href;

/**
 * Loads the Stryker config in a fresh process with these variables, as a run does.
 * @param {Record<string, string>} env
 * @param {string} [then] code run with the loaded config as `c`
 */
const loadConfig = (env, then = '') =>
  spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { default: c } = await import(${JSON.stringify(CONFIG_URL)}); ${then}`,
    ],
    {
      cwd: BACKEND,
      encoding: 'utf8',
      env: { ...process.env, STRYKER_SUITE: '', STRYKER_DB_SPECS: '', ...env },
    },
  );

/**
 * @typedef {{
 *   jest: {
 *     config?: { testMatch?: string[], reporters?: unknown[], testTimeout?: number },
 *     configFile?: string,
 *     enableFindRelatedTests?: boolean,
 *   },
 *   concurrency: number | string,
 *   dryRunTimeoutMinutes?: number,
 * }} StrykerConfig
 */

/** @param {Record<string, string>} env @returns {StrykerConfig} */
function strykerConfig(env) {
  const result = loadConfig(env, 'process.stdout.write(JSON.stringify(c));');
  assert.equal(result.status, 0, result.stderr);
  const parsed = /** @type {unknown} */ (JSON.parse(result.stdout));
  assert.ok(parsed !== null && typeof parsed === 'object', result.stdout);
  return /** @type {StrykerConfig} */ (parsed);
}

describe('stryker.config.mjs', () => {
  it('runs a db suite on the listed specs only, without the full-suite floor', () => {
    const config = strykerConfig({
      STRYKER_SUITE: 'db',
      STRYKER_DB_SPECS: 'src/a/__tests__/a.integration.spec.ts\nsrc/b/b.integration.spec.ts\n',
    });

    assert.deepEqual(config.jest.config.testMatch, [
      '**/src/a/__tests__/a.integration.spec.ts',
      '**/src/b/b.integration.spec.ts',
    ]);
    assert.equal(config.jest.configFile, undefined);
    assert.deepEqual(config.jest.config.reporters, ['default']);
    assert.equal(config.jest.config.testTimeout, 60_000);
    assert.equal(config.concurrency, 1);
    assert.ok(config.dryRunTimeoutMinutes >= 30);
  });

  it('refuses a db suite with no spec list, rather than run every integration suite', () => {
    const result = loadConfig({ STRYKER_SUITE: 'db', STRYKER_DB_SPECS: '' });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /STRYKER_DB_SPECS/);
  });

  it('leaves the unit suite as it was: its own config file, related tests per mutant', () => {
    const config = strykerConfig({});

    assert.equal(config.jest.configFile, 'jest.config.js');
    assert.equal(config.jest.config, undefined);
    assert.equal(config.jest.enableFindRelatedTests, true);
    assert.equal(config.concurrency, '50%');
    assert.equal(config.dryRunTimeoutMinutes, undefined);
  });
});
