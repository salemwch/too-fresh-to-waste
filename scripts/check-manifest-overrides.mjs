#!/usr/bin/env node
/**
 * Fails when a workspace manifest declares a dependency that the root
 * `pnpm.overrides` has to rescue.
 *
 * ## Why this exists
 *
 * `pnpm audit` reads the *resolved tree*. An override can force a safe version
 * while the app's own `package.json` still pins a vulnerable one, and the audit
 * stays silent because nothing vulnerable is installed. That is how
 * `apps/mobile` sat on `"sharp": "0.35.3"` and the backend on `"joi":
 * "17.13.4"` with a clean audit and three open Dependabot alerts.
 *
 * The divergence matters even when nothing vulnerable runs: narrow the override
 * and the old version returns with no gate failing, installing the workspace
 * alone reintroduces it outright, and the manifest stops being something a
 * reader can trust.
 *
 * ## What it checks
 *
 * 1. For every simple `name: version` override, any workspace declaring that
 *    same package at a version the override would have to raise is reported.
 *    Only plain-name overrides are considered - `parent>child` and `pkg@range`
 *    forms target a specific consumer on purpose, which is exactly what
 *    overrides are for, so they are skipped.
 * 2. No override range may be open-ended (`>=x`, `>x`, `*`, `latest`). An open
 *    range resolves the newest release, so the next `pnpm fix:lockfile` can jump
 *    a major silently: nodemailer went to 10.0.1 that way, and on 2026-10-12
 *    `uuid` and `react-email>glob` were found already moved across majors.
 * 3. No workspace's `test:ci` or `test:unit` may pass `--passWithNoTests`. In
 *    CI a run that finds no tests is a broken gate, not a pass; local `test`
 *    scripts may keep the flag. `test:unit` is what pre-push runs: mobile's
 *    matched `__tests__/unit`, a folder with no tests, so its 430 test files
 *    never ran before a push and the flag hid it (2026-12-07).
 * 6. A workspace with a `test` script has a `test:unit`. Pre-push runs
 *    `test:unit` for the changed packages, so a package without one is
 *    silently left out: web and shared were, until 2026-12-07.
 * 4. The build-script allowlist (`onlyBuiltDependencies` and its siblings)
 *    lives in pnpm-workspace.yaml only. When the root `package.json` `pnpm`
 *    field also has one, pnpm 10 runs that copy and silently ignores the yaml
 *    one (shown with a two-package experiment on 2026-10-13), while
 *    `pnpm config get` still prints the yaml list. Until 2026-10-13 both
 *    existed and disagreed, and the visible copy was the dead one (audit F-14).
 * 5. One Node version everywhere: CI's `NODE_VERSION` and every
 *    `FROM node:<version>` in an app Dockerfile match `.nvmrc`. Dependabot bumps
 *    the Dockerfile alone (#152), which would have CI test a different Node from
 *    the one production runs.
 *
 *   node scripts/check-manifest-overrides.mjs
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// MANIFEST_CHECK_ROOT lets scripts/__tests__ run the check against a fixture tree.
const ROOT = process.env.MANIFEST_CHECK_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');

const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const overrides = root.pnpm?.overrides ?? {};

/** Lowest version a range admits, good enough to compare intent. */
function floorOf(range) {
  const match = String(range).match(/(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : null;
}

function isBelow(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return true;
    if (a[i] > b[i]) return false;
  }
  return false;
}

const workspaces = [];
for (const group of ['apps', 'packages']) {
  const dir = join(ROOT, group);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    const manifest = join(dir, name, 'package.json');
    if (existsSync(manifest)) workspaces.push([`${group}/${name}`, manifest]);
  }
}

const findings = [];

for (const [label, manifestPath] of workspaces) {
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));

  for (const [selector, forced] of Object.entries(overrides)) {
    // Skip targeted selectors: `parent>child`, `pkg@range`, `parent@range>child`.
    if (selector.includes('>') || selector.includes('@')) continue;

    const forcedFloor = floorOf(forced);
    if (!forcedFloor) continue;

    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const declared = pkg[field]?.[selector];
      if (typeof declared !== 'string' || declared === '') continue;
      if (declared.startsWith('workspace:') || declared.startsWith('catalog:')) continue;

      const declaredFloor = floorOf(declared);
      if (!declaredFloor) continue;

      if (isBelow(declaredFloor, forcedFloor)) {
        findings.push(
          `${label}/package.json  ${field}.${selector} = "${declared}"  ` +
            `but the root override forces "${forced}"`,
        );
      }
    }
  }
}

/** True when any `||` alternative has a lower bound and no upper bound. */
function isOpenEnded(range) {
  const value = String(range).trim();
  if (value === '*' || value === 'latest') return true;
  return value.split('||').some(alt => /(^|\s)>=?\s*\d/.test(alt) && !alt.includes('<'));
}

const openOverrides = Object.entries(overrides)
  .filter(([, range]) => isOpenEnded(range))
  .map(([selector, range]) => `package.json  pnpm.overrides["${selector}"] = "${range}"`);

const zeroTestGates = [];
const missingUnitGates = [];
for (const [label, manifestPath] of workspaces) {
  const scripts = JSON.parse(readFileSync(manifestPath, 'utf8')).scripts ?? {};
  for (const name of ['test:ci', 'test:unit']) {
    const script = scripts[name];
    if (typeof script === 'string' && /--passWithNoTests\b/.test(script)) {
      zeroTestGates.push(`${label}/package.json  scripts["${name}"] = "${script}"`);
    }
  }
  if (typeof scripts.test === 'string' && typeof scripts['test:unit'] !== 'string') {
    missingUnitGates.push(`${label}/package.json  has "test" but no "test:unit"`);
  }
}

const BUILD_SETTINGS = [
  'onlyBuiltDependencies',
  'onlyBuiltDependenciesFile',
  'ignoredBuiltDependencies',
  'neverBuiltDependencies',
];
const shadowedBuildSettings = BUILD_SETTINGS.filter(key => root.pnpm?.[key] !== undefined).map(
  key => `package.json  pnpm.${key}`,
);

const nodeVersionDrift = [];
let nodePinCount = 0;
const nvmrcPath = join(ROOT, '.nvmrc');
const expectedNode = existsSync(nvmrcPath)
  ? readFileSync(nvmrcPath, 'utf8').trim().replace(/^v/, '')
  : null;
if (expectedNode !== null) {
  const expected = expectedNode;
  const pinned = [];
  const ciPath = join(ROOT, '.github', 'workflows', 'ci.yml');
  if (existsSync(ciPath)) {
    const match = readFileSync(ciPath, 'utf8').match(/^\s*NODE_VERSION:\s*["']?([\d.]+)["']?/m);
    if (match) pinned.push(['.github/workflows/ci.yml  NODE_VERSION', match[1]]);
  }
  const appsDir = join(ROOT, 'apps');
  for (const name of existsSync(appsDir) ? readdirSync(appsDir) : []) {
    const dockerfile = join(appsDir, name, 'Dockerfile');
    if (!existsSync(dockerfile)) continue;
    for (const [, version] of readFileSync(dockerfile, 'utf8').matchAll(
      /^FROM\s+node:([\d.]+)/gm,
    )) {
      pinned.push([`apps/${name}/Dockerfile  FROM node:${version}`, version]);
    }
  }
  nodePinCount = pinned.length;
  for (const [where, version] of pinned) {
    if (version !== expected) nodeVersionDrift.push(`${where}  (.nvmrc says ${expected})`);
  }
}

let failed = false;

if (findings.length > 0) {
  failed = true;
  console.error('Manifests declaring a version the root overrides have to rescue:\n');
  for (const f of findings) console.error(`  ${f}`);
  console.error(
    '\nRaise the manifest to match. `pnpm audit` cannot see this - it reads the\n' +
      'resolved tree, not the declaration. See docs/decisions/dependency-history.md,\n' +
      '"An override can hide a vulnerable pin in an app manifest".\n',
  );
}

if (openOverrides.length > 0) {
  failed = true;
  console.error(
    'Open-ended override ranges (they can cross a major on the next lockfile regeneration):\n',
  );
  for (const f of openOverrides) console.error(`  ${f}`);
  console.error(
    '\nBound each at the major the lockfile resolves today (`^x`), not at the\n' +
      'security floor if the tree has already moved past it. See\n' +
      'docs/decisions/dependency-history.md, 2026-10-12.\n',
  );
}

if (zeroTestGates.length > 0) {
  failed = true;
  console.error('CI test scripts that pass when they find no tests:\n');
  for (const f of zeroTestGates) console.error(`  ${f}`);
  console.error(
    '\nRemove --passWithNoTests from test:ci and test:unit; keep it in the local test\n' +
      'script if wanted.\n',
  );
}

if (missingUnitGates.length > 0) {
  failed = true;
  console.error('Workspaces whose tests pre-push never runs:\n');
  for (const f of missingUnitGates) console.error(`  ${f}`);
  console.error(
    '\nAdd a test:unit (pre-push runs `turbo run test:unit` for changed packages).\n',
  );
}

if (shadowedBuildSettings.length > 0) {
  failed = true;
  console.error('Build-script settings in package.json (pnpm-workspace.yaml is their home):\n');
  for (const f of shadowedBuildSettings) console.error(`  ${f}`);
  console.error(
    '\nMove them to pnpm-workspace.yaml and delete these. When both exist, pnpm runs\n' +
      'this copy and silently ignores the yaml one.\n',
  );
}

if (nodeVersionDrift.length > 0) {
  failed = true;
  console.error('Node versions that disagree with .nvmrc:\n');
  for (const f of nodeVersionDrift) console.error(`  ${f}`);
  console.error(
    '\nMove .nvmrc, CI NODE_VERSION and the Dockerfile FROM lines together, so CI\n' +
      'tests the Node that production runs.\n',
  );
}

if (failed) process.exit(1);

const nodeSummary =
  expectedNode === null ? '' : `; Node ${expectedNode} in .nvmrc and all ${nodePinCount} pins`;
console.log(
  `manifest/override agreement: no workspace under-declares any of the ` +
    `${Object.keys(overrides).filter(k => !k.includes('>') && !k.includes('@')).length} ` +
    `plain-name overrides; all ${Object.keys(overrides).length} override ranges are bounded; ` +
    `no test:ci or test:unit passes on zero tests; every tested workspace has a test:unit; ` +
      `build-script settings only in pnpm-workspace.yaml${nodeSummary}`,
);
