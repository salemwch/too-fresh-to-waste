// Tests for scripts/ci/affected-tests.mjs, which picks the files a pull
// request's backend run starts `jest --findRelatedTests` from. A wrong answer
// does not fail a build: it silently leaves out a test that would have. So the
// cases below check what it leaves in, against a real git repository and
// against the real backend.
// Before anything spawns git: see git-isolation.mjs.
import './git-isolation.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { READS_ONLY_PACKAGES, select } from '../ci/affected-tests.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../ci/affected-tests.mjs');
const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/food-waste-backend');
const scratch = [];

after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** @param {Record<string, string>} contents */
const reader = contents => (/** @type {string} */ path) => contents[path] ?? '';

describe('select', () => {
  it('starts from the TypeScript files the change touched', () => {
    const picked = select({
      changed: ['src/orders/orders.service.ts', 'src/orders/README.md'],
      files: ['src/orders/orders.service.ts', 'src/orders/__tests__/orders.spec.ts'],
      read: reader({}),
    });

    assert.deepEqual(picked, ['src/orders/orders.service.ts']);
  });

  it('always adds a test that reads files or runs a command, whatever changed', () => {
    const files = [
      'src/a/__tests__/scan.spec.ts',
      'src/a/__tests__/plain.spec.ts',
      'src/b/run.spec.ts',
      'test/security/inventory.ts',
      'src/a/a.service.ts',
    ];
    const picked = select({
      changed: [],
      files,
      read: reader({
        'src/a/__tests__/scan.spec.ts': "import { readFileSync } from 'node:fs';",
        'src/a/__tests__/plain.spec.ts': "import { A } from '../a.service';",
        'src/b/run.spec.ts': 'execFileSync("git", ["ls-files"]);',
        'test/security/inventory.ts': 'fs.readdirSync(dir)',
        // Source that reads files is not a test: only its own tests run.
        'src/a/a.service.ts': 'readFileSync(template)',
      }),
    });

    assert.deepEqual(picked, [
      'src/a/__tests__/scan.spec.ts',
      'src/b/run.spec.ts',
      'test/security/inventory.ts',
    ]);
  });

  it('leaves out a helper that reads only packages/ (a change there runs every suite)', () => {
    const [helper] = READS_ONLY_PACKAGES;
    const picked = select({
      changed: [],
      files: [helper],
      read: reader({ [helper]: 'readFileSync(openapi)' }),
    });

    assert.deepEqual(picked, []);
  });

  it('lists each file once, in order', () => {
    const picked = select({
      changed: ['src/z.spec.ts', 'src/a.ts'],
      files: ['src/z.spec.ts'],
      read: reader({ 'src/z.spec.ts': 'readFileSync(x)' }),
    });

    assert.deepEqual(picked, ['src/a.ts', 'src/z.spec.ts']);
  });
});

describe('affected-tests.mjs on a pull request merge commit', () => {
  /** @param {string} cwd @param {...string} args */
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  /** @param {string} cwd @param {Record<string, string>} files */
  const write = (cwd, files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
  };

  it('diffs against the base, inside the app, without deleted files', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'affected-'));
    scratch.push(cwd);
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'config', 'user.email', 'ci@example.test');
    git(cwd, 'config', 'user.name', 'ci');
    write(cwd, {
      'app/src/kept.ts': 'a',
      'app/src/gone.ts': 'a',
      'other/src/x.ts': 'a',
      'app/src/__tests__/scan.spec.ts': "readFileSync('x')",
    });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'base');
    git(cwd, 'checkout', '-q', '-b', 'feature');
    write(cwd, { 'app/src/kept.ts': 'b', 'app/src/new.ts': 'b', 'other/src/x.ts': 'b' });
    git(cwd, 'rm', '-q', 'app/src/gone.ts');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'change');
    git(cwd, 'checkout', '-q', 'main');
    git(cwd, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');

    const r = spawnSync('node', [SCRIPT, 'app'], { cwd, encoding: 'utf8' });

    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'src/__tests__/scan.spec.ts src/kept.ts src/new.ts\n');
  });

  it('fails, rather than selecting nothing, when the base is not in the checkout', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'affected-'));
    scratch.push(cwd);
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'config', 'user.email', 'ci@example.test');
    git(cwd, 'config', 'user.name', 'ci');
    write(cwd, { 'app/src/a.ts': 'a' });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'only');

    const r = spawnSync('node', [SCRIPT, 'app'], { cwd, encoding: 'utf8' });

    assert.notEqual(r.status, 0);
  });
});

describe('affected-tests.mjs on the real backend', () => {
  const files = spawnSync('git', ['ls-files', '--', 'src', 'test'], {
    cwd: BACKEND,
    encoding: 'utf8',
  })
    .stdout.split('\n')
    .filter(Boolean);
  const always = select({
    changed: [],
    files,
    read: path => readFileSync(join(BACKEND, path), 'utf8'),
  });

  for (const known of [
    // Registration-chain checks that scan the source tree.
    'src/app-config/__tests__/kill-switch-sites.spec.ts',
    'src/common/dto/__tests__/api-property-types.spec.ts',
    'src/common/constants/__tests__/cron-schedule.spec.ts',
    // Reads the web app's messages.
    'src/merchant-wins/__tests__/esg-tier-labels.spec.ts',
    // Walks every controller for the authorization matrix.
    'test/security/route-inventory.ts',
  ]) {
    it(`always runs ${known}`, () => {
      assert.ok(always.includes(known), `not selected; selected:\n${always.join('\n')}`);
    });
  }

  it('names only helpers that exist', () => {
    for (const helper of READS_ONLY_PACKAGES) {
      assert.ok(existsSync(join(BACKEND, helper)), `${helper} is gone: drop it from the list`);
    }
  });
});

describe('git-isolation.mjs', () => {
  it('drops the repository a git hook names, so a test runs git in its own', () => {
    const helper = pathToFileURL(
      resolve(dirname(fileURLToPath(import.meta.url)), 'git-isolation.mjs'),
    );
    const r = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `await import(${JSON.stringify(helper.href)});
         console.log(process.env.GIT_DIR ?? 'unset', process.env.GIT_WORK_TREE ?? 'unset');`,
      ],
      {
        encoding: 'utf8',
        // What git exports to the pre-push hook when it runs from a worktree.
        env: { ...process.env, GIT_DIR: '/repo/.git/worktrees/w', GIT_WORK_TREE: '/repo/w' },
      },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'unset unset');
  });

  it('is imported by every script test that starts a process', () => {
    // A test that forgets it runs git against the repository being pushed,
    // not its own: on 2026-11-17 that rewrote the shared config (core.bare,
    // user.name) and added commits and branches, from the pre-push hook.
    const here = dirname(fileURLToPath(import.meta.url));
    const missing = readdirSync(here)
      .filter(name => name.endsWith('.test.mjs'))
      .filter(name => {
        const text = readFileSync(join(here, name), 'utf8');
        return (
          text.includes("'node:child_process'") && !text.includes("import './git-isolation.mjs';")
        );
      });
    assert.deepEqual(missing, []);
  });
});
