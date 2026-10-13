#!/usr/bin/env node
/**
 * Fails when a workspace Jest config does not register the minimum-test floor.
 *
 * packages/jest-config/min-tests-reporter.js fails a full run that passed
 * fewer tests than the config's `minPassedTests` (audit F-15). That only
 * protects the configs that register it, and dropping the `reporters` line, or
 * a new config that forgets it, changes nothing a test would see. So every
 * Jest config under apps/* and packages/* is loaded the way Jest loads it
 * (next/jest exports an async function) and must name the reporter with a
 * positive integer floor.
 *
 *   node scripts/check-jest-floors.mjs
 */

import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPORTER = '@foodwaste/jest-config/min-tests-reporter';

/** The floor a loaded config registers, or the reason it has none. */
export function floorOf(config) {
  const reporters = Array.isArray(config?.reporters) ? config.reporters : [];
  const entry = reporters.find(r => (Array.isArray(r) ? r[0] : r) === REPORTER);
  if (entry === undefined) return { error: `does not register ${REPORTER}` };
  const min = Array.isArray(entry) ? entry[1]?.minPassedTests : undefined;
  if (!Number.isInteger(min) || min < 1) {
    return { error: `registers ${REPORTER} without a positive integer minPassedTests` };
  }
  return { floor: min };
}

/** Loads a config from its own folder, as Jest does (next/jest resolves from cwd). */
export async function loadJestConfig(path) {
  const require = createRequire(import.meta.url);
  const previous = process.cwd();
  process.chdir(dirname(path));
  try {
    const exported = require(path);
    const resolved = typeof exported === 'function' ? await exported() : exported;
    return resolved;
  } finally {
    process.chdir(previous);
  }
}

/** Workspace Jest configs: jest*.config.js directly inside apps/* and packages/*. */
export function listConfigs(root) {
  const configs = [];
  for (const group of ['apps', 'packages']) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const workspace of readdirSync(groupDir, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      for (const file of readdirSync(join(groupDir, workspace.name))) {
        if (/^jest[^/]*.config.js$/.test(file)) configs.push(`${group}/${workspace.name}/${file}`);
      }
    }
  }
  return configs.sort();
}

async function main() {
  const root = process.env.JEST_FLOORS_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
  const configs = listConfigs(root);
  const problems = [];
  const floors = [];

  for (const file of configs) {
    let config;
    try {
      config = await loadJestConfig(join(root, file));
    } catch (error) {
      problems.push(`${file}  could not be loaded: ${error.message}`);
      continue;
    }
    const result = floorOf(config);
    if (result.error) problems.push(`${file}  ${result.error}`);
    else floors.push(`${file}=${result.floor}`);
  }

  if (configs.length === 0) problems.push('no Jest configs found under apps/* or packages/*');

  if (problems.length > 0) {
    console.error('Jest configs without a minimum-test floor:\n');
    for (const p of problems) console.error('  ' + p);
    console.error(
      `\nAdd reporters: ['default', ['${REPORTER}', { minPassedTests: <measured count> }]].\n` +
        'See packages/jest-config/min-tests-reporter.js.\n',
    );
    process.exit(1);
  }
  console.log(`jest floors: ${floors.join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
