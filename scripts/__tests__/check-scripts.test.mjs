// Tests for the repository check scripts run by CI's verify step. Each check is
// a gate: if it silently passed everything, nothing else would notice. They
// run against throwaway fixture trees, never the real repository.
// Before anything spawns git: see git-isolation.mjs.
import './git-isolation.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { floorOf, listConfigs, REPORTER } from '../check-jest-floors.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'check-scripts-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  }
  return root;
}

function run(script, env) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, script)], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true });
});

describe('check-manifest-overrides', () => {
  const app = { name: 'a', scripts: { 'test:ci': 'jest --ci' } };

  it('passes a clean tree', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: {} } },
      'apps/a/package.json': app,
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 0, output);
  });

  for (const key of [
    'onlyBuiltDependencies',
    'ignoredBuiltDependencies',
    'neverBuiltDependencies',
  ]) {
    it(`fails a build-script setting (${key}) in the root package.json`, () => {
      const root = fixture({
        'package.json': { pnpm: { overrides: {}, [key]: ['esbuild'] } },
        'apps/a/package.json': app,
      });

      const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

      assert.equal(status, 1, output);
      assert.match(output, new RegExp(`pnpm\\.${key}`));
    });
  }

  it('fails an open-ended override range', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: { uuid: '>=11.0.0' } } },
      'apps/a/package.json': app,
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /Open-ended override ranges/);
  });

  it('fails a test:ci that passes on zero tests', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: {} } },
      'apps/a/package.json': { name: 'a', scripts: { 'test:ci': 'jest --ci --passWithNoTests' } },
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /pass when they find no tests/);
  });

  it('fails a test:unit that passes on zero tests', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: {} } },
      'apps/a/package.json': {
        name: 'a',
        scripts: { test: 'jest', 'test:unit': 'jest --testPathPattern=unit --passWithNoTests' },
      },
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /scripts\["test:unit"\]/);
  });

  it('fails a workspace with tests that pre-push would never run', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: {} } },
      'packages/s/package.json': { name: 's', scripts: { test: 'jest' } },
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /packages\/s\/package\.json {2}has "test" but no "test:unit"/);
  });

  it('passes a workspace with both test and test:unit', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: {} } },
      'packages/s/package.json': { name: 's', scripts: { test: 'jest', 'test:unit': 'jest' } },
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 0, output);
  });

  it('fails a manifest pinned below what the root override forces', () => {
    const root = fixture({
      'package.json': { pnpm: { overrides: { joi: '^18.2.9' } } },
      'apps/a/package.json': { ...app, dependencies: { joi: '17.13.4' } },
    });

    const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /root overrides have to rescue/);
  });

  describe('one Node version everywhere', () => {
    const dockerfile = version =>
      `FROM node:${version}-alpine@sha256:${'a'.repeat(64)} AS deps\n` +
      `RUN echo build\n` +
      `FROM node:${version}-alpine@sha256:${'a'.repeat(64)} AS runner\n`;
    const ci = version => `env:\n  NODE_VERSION: "${version}"\n`;
    const tree = ({ nvmrc, ciVersion, dockerVersion }) =>
      fixture({
        'package.json': { pnpm: { overrides: {} } },
        'apps/a/package.json': app,
        '.nvmrc': nvmrc,
        '.github/workflows/ci.yml': ci(ciVersion),
        'apps/a/Dockerfile': dockerfile(dockerVersion),
      });

    it('passes when .nvmrc, CI and every Dockerfile stage agree', () => {
      const root = tree({ nvmrc: '24.22.1', ciVersion: '24.22.1', dockerVersion: '24.22.1' });

      const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

      assert.equal(status, 0, output);
    });

    it('fails a Dockerfile bumped alone (the Dependabot case)', () => {
      const root = tree({ nvmrc: '24.11.1', ciVersion: '24.11.1', dockerVersion: '24.22.0' });

      const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

      assert.equal(status, 1, output);
      assert.match(output, /disagree with \.nvmrc/);
      assert.match(output, /apps\/a\/Dockerfile {2}FROM node:24\.22\.0/);
    });

    it('fails a CI NODE_VERSION that differs from .nvmrc', () => {
      const root = tree({ nvmrc: '24.22.1', ciVersion: '24.11.1', dockerVersion: '24.22.1' });

      const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

      assert.equal(status, 1, output);
      assert.match(output, /ci\.yml {2}NODE_VERSION/);
    });

    it('accepts a v-prefixed .nvmrc with a trailing newline', () => {
      const root = tree({ nvmrc: 'v24.22.1\n', ciVersion: '24.22.1', dockerVersion: '24.22.1' });

      const { status, output } = run('check-manifest-overrides.mjs', { MANIFEST_CHECK_ROOT: root });

      assert.equal(status, 0, output);
    });
  });
});

describe('check-jest-floors', () => {
  it('reads the floor a config registers', () => {
    assert.deepEqual(floorOf({ reporters: ['default', [REPORTER, { minPassedTests: 12 }]] }), {
      floor: 12,
    });
  });

  for (const [why, config] of [
    ['no reporters', {}],
    ['only the default reporter', { reporters: ['default'] }],
    ['the reporter without options', { reporters: [REPORTER] }],
    ['a zero floor', { reporters: [[REPORTER, { minPassedTests: 0 }]] }],
    ['a string floor', { reporters: [[REPORTER, { minPassedTests: '12' }]] }],
  ]) {
    it(`rejects a config with ${why}`, () => {
      assert.ok(floorOf(config).error);
    });
  }

  it('lists jest*.config.js in every workspace and nothing deeper', () => {
    const root = fixture({
      'apps/api/jest.config.js': '',
      'apps/api/jest-integration.config.js': '',
      'apps/api/src/jest.config.js': '',
      'packages/lib/jest.config.js': '',
      'packages/lib/playwright.config.js': '',
    });

    assert.deepEqual(listConfigs(root), [
      'apps/api/jest-integration.config.js',
      'apps/api/jest.config.js',
      'packages/lib/jest.config.js',
    ]);
  });

  it('fails a workspace config that drops its floor', () => {
    const root = fixture({
      'apps/good/jest.config.js': `module.exports = { reporters: [['${REPORTER}', { minPassedTests: 3 }]] };`,
      'apps/bad/jest.config.js': `module.exports = { reporters: ['default'] };`,
    });

    const { status, output } = run('check-jest-floors.mjs', { JEST_FLOORS_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /apps\/bad\/jest\.config\.js {2}does not register/);
    assert.doesNotMatch(output, /apps\/good/);
  });

  it('fails a tree with no Jest config at all', () => {
    const root = fixture({ 'apps/a/package.json': {} });

    const { status, output } = run('check-jest-floors.mjs', { JEST_FLOORS_ROOT: root });

    assert.equal(status, 1, output);
    assert.match(output, /no Jest configs found/);
  });
});

describe('check-module-readmes', () => {
  const MODULE = 'import { Module } from "@nestjs/common";\n';
  const check = src => run('check-module-readmes.js', { MODULE_DOCS_SRC: src });

  for (const [label, doc] of [
    ['a README.md', 'reviews/README.md'],
    ['a doc named after the module', 'reviews/reviews.md'],
  ]) {
    it(`passes a module with ${label}`, () => {
      const src = fixture({ 'reviews/reviews.module.ts': MODULE, [doc]: '# Reviews\n' });
      assert.equal(check(src).status, 0);
    });
  }

  it('passes a plural module whose doc is singular (offers/offer.md)', () => {
    const src = fixture({ 'offers/offers.module.ts': MODULE, 'offers/offer.md': '# Offers\n' });
    assert.equal(check(src).status, 0);
  });

  it('fails a module whose only doc documents a part of it, and names the module', () => {
    const src = fixture({
      'offers/offers.module.ts': MODULE,
      'offers/offer.md': '# Offers\n',
      'admin/admin.module.ts': MODULE,
      'admin/EVENTS_IMPLEMENTATION_GUIDE.md': '# Events\n',
    });
    const { status, output } = check(src);
    assert.equal(status, 1);
    assert.match(output, /1\.\S* admin/);
    assert.doesNotMatch(output, /\d\.\S* offers/);
  });

  // CI runs on Linux, where readme.md is not README.md. Matching the case
  // exactly makes Windows and macOS fail where CI would, instead of passing.
  it('fails a module whose doc differs from README.md only in case', () => {
    const src = fixture({
      'reviews/reviews.module.ts': MODULE,
      'reviews/readme.md': '# Reviews\n',
    });
    assert.equal(check(src).status, 1);
  });

  it('fails a nested module with no doc', () => {
    const src = fixture({
      'reviews/reviews.module.ts': MODULE,
      'reviews/reviews.md': '# Reviews\n',
      'reviews/replies/replies.module.ts': MODULE,
    });
    assert.equal(check(src).status, 1);
  });
});
