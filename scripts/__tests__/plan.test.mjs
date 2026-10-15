// Tests for scripts/ci/plan.sh, which decides which CI jobs a run needs. A
// wrong answer here does not fail a build: it silently skips the tests that
// would have. So every case below drives the real script against a real git
// repository and checks what it decided.
//
// The first version piped `git diff` into a function; in sh that function ran
// in a subshell and every change looked like "nothing changed". The
// "classifies a pull request" cases are the ones that caught it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const PLAN = resolve(dirname(fileURLToPath(import.meta.url)), '../ci/plan.sh');
const scratch = [];

after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** @param {string} cwd @param {...string} args @returns {string} */
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function write(cwd, files) {
  for (const path of files) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), `${path} ${Math.random()}\n`);
  }
}

/**
 * A repository whose HEAD is the merge commit GitHub builds for a pull request
 * that changes `files`: first parent the base, second the branch.
 */
function pullRequest(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'plan-'));
  scratch.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 'ci@example.test');
  git(cwd, 'config', 'user.name', 'ci');
  write(cwd, ['README.md', 'apps/web/a.ts', 'apps/food-waste-backend/a.ts']);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'base');
  const base = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', '-b', 'feature');
  write(cwd, files);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'change');
  git(cwd, 'checkout', '-q', 'main');
  git(cwd, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  return { cwd, base };
}

/** @typedef {{ scope: string, shard?: number, filter: string }} MatrixEntry */

/** @param {string} json @returns {MatrixEntry[]} */
const matrixOf = json => {
  const parsed = /** @type {unknown} */ (JSON.parse(json));
  assert.ok(Array.isArray(parsed), `unit_matrix is not a list: ${json}`);
  /** @type {MatrixEntry[]} */
  const entries = [];
  for (const item of /** @type {unknown[]} */ (parsed)) {
    // The shape ci.yml's unit job reads; anything else is a plan.sh bug.
    const { scope, shard, filter } = /** @type {Record<string, unknown>} */ (item);
    assert.equal(typeof scope, 'string', `entry without a scope: ${json}`);
    assert.equal(typeof filter, 'string', `entry without a filter: ${json}`);
    entries.push({
      scope: String(scope),
      filter: String(filter),
      ...(typeof shard === 'number' ? { shard } : {}),
    });
  }
  return entries;
};

/** @param {string} cwd @param {Record<string, string>} [env] */
function plan(cwd, env = {}) {
  const r = spawnSync('sh', [PLAN], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: '', ...env },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = /^(tree|reuse|code|backend|security|unit_matrix)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  out.scopes = matrixOf(out.unit_matrix).map(entry => entry.scope);
  out.log = r.stdout;
  return out;
}

const ALL = ['backend-1', 'backend-2', 'backend-3', 'mobile', 'web', 'rest'];

describe('plan.sh classifies a pull request by what it changes', () => {
  it('runs only the web suite for a web-only change', () => {
    const { cwd } = pullRequest(['apps/web/src/page.tsx']);
    const p = plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' });

    assert.deepEqual(p.scopes, ['web']);
    assert.equal(p.code, 'true');
    assert.equal(p.backend, 'false');
  });

  it('runs the backend shards, integration and the image for a backend change', () => {
    const { cwd } = pullRequest(['apps/food-waste-backend/src/orders/order.service.ts']);
    const p = plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' });

    assert.deepEqual(p.scopes, ['backend-1', 'backend-2', 'backend-3']);
    assert.equal(p.backend, 'true');
  });

  it('keeps the shard arguments the backend gate relies on', () => {
    const { cwd } = pullRequest(['apps/food-waste-backend/x.ts']);
    const [, entry] = matrixOf(plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' }).unit_matrix);

    assert.equal(entry.shard, 2);
    assert.match(entry.filter, /--shard=2\/3 --coverageThreshold=\{\} /);
    assert.match(entry.filter, /--outputFile=coverage\/test-results\.json$/);
  });

  it('runs no build or test for documentation only, but still scans it for secrets', () => {
    const { cwd } = pullRequest(['README.md', '.claude/work/x.md', 'docs/guide.md']);
    const p = plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' });

    assert.deepEqual(p.scopes, []);
    assert.equal(p.code, 'false');
    assert.equal(p.security, 'true');
  });

  it('treats Markdown inside an app as that app (blog posts are rendered)', () => {
    const { cwd } = pullRequest(['apps/web/src/content/blog/post.mdx', 'apps/web/README.md']);

    assert.deepEqual(plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' }).scopes, ['web']);
  });

  for (const path of [
    'packages/shared/src/index.ts',
    'pnpm-lock.yaml',
    'package.json',
    '.github/workflows/ci.yml',
    'scripts/ci/test-unit.sh',
    'docker-compose.yml',
    'turbo.json',
  ]) {
    it(`runs everything when ${path} changes (shared or unknown)`, () => {
      const { cwd } = pullRequest([path]);
      const p = plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' });

      assert.deepEqual(p.scopes, ALL);
      assert.equal(p.backend, 'true');
    });
  }

  it('runs nothing for a draft, not even the secret scans', () => {
    const { cwd } = pullRequest(['apps/web/a.ts']);
    const p = plan(cwd, { GITHUB_EVENT_NAME: 'pull_request', CI_PR_DRAFT: 'true' });

    assert.deepEqual(p.scopes, []);
    assert.equal(p.security, 'false');
  });

  it('runs everything when the base cannot be diffed (a commit with no parent)', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'plan-'));
    scratch.push(cwd);
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'config', 'user.email', 'ci@example.test');
    git(cwd, 'config', 'user.name', 'ci');
    write(cwd, ['apps/web/a.ts']);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'only');

    assert.deepEqual(plan(cwd, { GITHUB_EVENT_NAME: 'pull_request' }).scopes, ALL);
  });
});

describe('plan.sh on pushes, schedules and manual runs', () => {
  it('classifies a branch push from the previous tip', () => {
    const { cwd, base } = pullRequest(['apps/mobile/App.tsx']);
    const p = plan(cwd, {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/ci/x',
      CI_COMMIT_BEFORE_SHA: base,
    });

    assert.deepEqual(p.scopes, ['mobile']);
  });

  it('runs everything for a new branch (no previous tip)', () => {
    const { cwd } = pullRequest(['apps/mobile/App.tsx']);
    const p = plan(cwd, {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/ci/x',
      CI_COMMIT_BEFORE_SHA: '0000000000000000000000000000000000000000',
    });

    assert.deepEqual(p.scopes, ALL);
  });

  it('runs everything when the previous tip is not in the checkout (force push)', () => {
    const { cwd } = pullRequest(['apps/mobile/App.tsx']);
    const p = plan(cwd, {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/ci/x',
      CI_COMMIT_BEFORE_SHA: 'a'.repeat(40),
    });

    assert.deepEqual(p.scopes, ALL);
  });

  for (const event of ['schedule', 'workflow_dispatch']) {
    it(`checks everything on a ${event} run`, () => {
      const { cwd } = pullRequest(['README.md']);

      assert.deepEqual(plan(cwd, { GITHUB_EVENT_NAME: event }).scopes, ALL);
    });
  }
});

describe('plan.sh on a push to master that merges a tested pull request', () => {
  /** A `gh` stand-in: the merged PR's head, its passing run, and the tree that run recorded. */
  function fakeGh(testedTree) {
    const bin = mkdtempSync(join(tmpdir(), 'plan-gh-'));
    scratch.push(bin);
    const script = [
      '#!/bin/sh',
      'case "$1 $2" in',
      '  "api repos/"*) echo "headsha" ;;',
      '  "run list") echo "4242" ;;',
      '  "run download")',
      '    while [ $# -gt 0 ]; do [ "$1" = --dir ] && dir=$2; shift; done',
      testedTree === null ? '    exit 1 ;;' : `    echo "${testedTree}" > "$dir/tree" ;;`,
      'esac',
    ].join('\n');
    writeFileSync(join(bin, 'gh'), `${script}\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    return bin;
  }

  /** @param {string} cwd @param {string} bin @param {string} before */
  const masterPush = (cwd, bin, before) =>
    plan(cwd, {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/master',
      GITHUB_SHA: 'merge',
      GITHUB_REPOSITORY: 'o/r',
      CI_COMMIT_BEFORE_SHA: before,
      PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
    });

  it('re-runs nothing when the pull request passed on this exact tree', () => {
    const { cwd, base } = pullRequest(['apps/food-waste-backend/a.ts']);
    const tree = git(cwd, 'rev-parse', 'HEAD^{tree}');
    const p = masterPush(cwd, fakeGh(tree), base);

    assert.equal(p.reuse, 'true');
    assert.deepEqual(p.scopes, []);
    assert.equal(p.backend, 'false');
    assert.equal(p.security, 'false');
  });

  it('runs what changed when master moved after the pull request was tested', () => {
    const { cwd, base } = pullRequest(['apps/food-waste-backend/a.ts']);
    const p = masterPush(cwd, fakeGh('0123456789abcdef0123456789abcdef01234567'), base);

    assert.equal(p.reuse, 'false');
    assert.deepEqual(p.scopes, ['backend-1', 'backend-2', 'backend-3']);
  });

  it('runs what changed when the pull request run recorded no tree', () => {
    const { cwd, base } = pullRequest(['apps/web/a.ts']);
    const p = masterPush(cwd, fakeGh(null), base);

    assert.equal(p.reuse, 'false');
    assert.deepEqual(p.scopes, ['web']);
  });
});
