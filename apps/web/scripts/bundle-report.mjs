#!/usr/bin/env node
/**
 * How much JavaScript each route makes the browser download before it can run.
 *
 * In the App Router a route's first load is a set of hashed chunks shared with
 * other routes, and only Next's module graph knows which ones. So this reads
 * that graph from Next itself (`next analyze export`) instead of measuring
 * files: a chunk counts for a route when it is a client chunk of that route and
 * not reachable only through a lazy (`async`) group. On 2026-10-27 the sum for
 * the home page was 1,230.5 KB raw against 1,232 KB served in production.
 *
 *   pnpm --filter @foodwaste/web analyze --output --snapshot <name>   build the graph
 *   pnpm --filter @foodwaste/web bundle:report                         latest snapshot
 *   ... bundle:report --snapshot before --route /[locale]               top packages
 *   ... bundle:report --save before.json                                keep a summary
 *   ... bundle:report --compare before.json                             deltas per route
 *   pnpm --filter @foodwaste/web check:bundle      analyze + fail on growth past the baseline
 *   pnpm --filter @foodwaste/web snapshot:bundle   analyze + rewrite scripts/bundle-baseline.json
 *
 * Raw bytes are the yardstick: they matched production exactly, while the
 * analyzer's compressed size is an estimate (499 KB vs 405 KB gzip served).
 * Decision in .claude/work/web-performance.md (2026-10-27).
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** The export format this was written against; another one fails loudly. */
export const SCHEMA_VERSION = 1;

/** Browser chunks are served from `/_next/static/`; everything else is server. */
export const isClientChunk = filename =>
  filename.includes('/_next/static/') && filename.endsWith('.js');

/**
 * The npm package a module came from, or `app:<dir>` for our own source, so a
 * report reads "recharts 90 KB" instead of a list of 400 files.
 */
export function packageOf(sourcePath) {
  const flat = sourcePath.replace(/node_modules\/\.pnpm\/[^/]+\/node_modules\//g, 'node_modules/');
  const segments = flat.split('node_modules/');
  if (segments.length > 1) {
    const [first, second] = segments.at(-1).split('/');
    return first.startsWith('@') ? `${first}/${second}` : first;
  }
  const app = /apps\/web\/src\/((?:[^/]+\/)?[^/]+)/.exec(sourcePath);
  if (app) return `app:${app[1].replace(/\.[jt]sx?$/, '')}`;
  return sourcePath
    .replace(/^\[project\]\//, '')
    .split('/')
    .slice(0, 2)
    .join('/');
}

function bytes(record, field) {
  const value = record[field];
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `analyzer record has no valid ${field}: ${JSON.stringify(record).slice(0, 200)}`,
    );
  }
  return value;
}

/**
 * @typedef {{ raw: number, compressed: number, lazyRaw: number, packages: Record<string, number> }} RouteSummary
 */

/**
 * Per route: initial client JS (raw and compressed), lazy client JS, and the
 * raw bytes each package contributes to the initial load.
 */
export function summarize(records) {
  const clientOutputs = new Map();
  const lazyOutputs = new Map();
  const eagerOutputs = new Map();
  const parts = new Map();
  const add = (map, key, value) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(value);

  for (const record of records) {
    switch (record.type) {
      case 'meta':
        if (record.schema_version !== SCHEMA_VERSION) {
          throw new Error(
            `next analyze export schema ${record.schema_version}, this script reads ${SCHEMA_VERSION}`,
          );
        }
        break;
      case 'output':
        if (isClientChunk(record.filename)) add(clientOutputs, record.route, record.filename);
        break;
      case 'group':
        for (const filename of record.outputs ?? []) {
          if (!isClientChunk(filename)) continue;
          add(record.kind === 'async' ? lazyOutputs : eagerOutputs, record.route, filename);
        }
        break;
      case 'part':
        if (isClientChunk(record.filename)) {
          const key = `${record.route}\n${record.filename}`;
          (parts.get(key) ?? parts.set(key, []).get(key)).push(record);
        }
        break;
      default:
        break;
    }
  }

  /** @type {Record<string, RouteSummary>} */
  const routes = {};
  for (const [route, filenames] of clientOutputs) {
    const lazy = lazyOutputs.get(route) ?? new Set();
    const eager = eagerOutputs.get(route) ?? new Set();
    const summary = { raw: 0, compressed: 0, lazyRaw: 0, packages: {} };
    for (const filename of filenames) {
      // A chunk in a lazy group can also be in the bootstrap one; then it loads first.
      const isLazy = lazy.has(filename) && !eager.has(filename);
      for (const part of parts.get(`${route}\n${filename}`) ?? []) {
        const size = bytes(part, 'size');
        if (isLazy) {
          summary.lazyRaw += size;
          continue;
        }
        summary.raw += size;
        summary.compressed += bytes(part, 'compressed_size');
        const pkg = packageOf(part.source_path ?? '');
        summary.packages[pkg] = (summary.packages[pkg] ?? 0) + size;
      }
    }
    routes[route] = summary;
  }
  return routes;
}

/** Routes in either summary, with the change in initial raw bytes. */
export function compare(base, current) {
  const names = [...new Set([...Object.keys(base), ...Object.keys(current)])];
  return names
    .map(route => {
      const before = base[route]?.raw ?? null;
      const after = current[route]?.raw ?? null;
      return { route, before, after, delta: (after ?? 0) - (before ?? 0) };
    })
    .sort((a, b) => a.delta - b.delta || a.route.localeCompare(b.route));
}

/**
 * How far a route may grow past the committed baseline before the check fails.
 * Enough for an ordinary feature; well under the regressions this was built
 * from (axios 51 KB, recharts 360 KB, the merchant barrel 541-708 KB).
 */
export const TOLERANCE_KB = 20;

/** The committed baseline: initial raw KB per route, one decimal. */
export function toBaseline(routes) {
  return Object.fromEntries(
    Object.entries(routes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([route, summary]) => [route, Math.round((summary.raw / 1024) * 10) / 10]),
  );
}

/**
 * Routes that grew past the baseline by more than the tolerance, and routes
 * the baseline has never seen (a new page's size is reviewed once, like any
 * other growth). A route that left only needs the baseline rewritten.
 */
export function checkAgainstBaseline(routes, baseline, toleranceKb = TOLERANCE_KB) {
  const current = toBaseline(routes);
  const grown = [];
  const added = [];
  for (const [route, afterKb] of Object.entries(current)) {
    const beforeKb = baseline[route];
    if (beforeKb === undefined) added.push({ route, afterKb });
    else if (afterKb - beforeKb > toleranceKb) {
      grown.push({ route, beforeKb, afterKb, deltaKb: Math.round((afterKb - beforeKb) * 10) / 10 });
    }
  }
  const removed = Object.keys(baseline).filter(route => !(route in current));
  return { grown, added, removed, ok: grown.length === 0 && added.length === 0 };
}

const kb = n => (n / 1024).toFixed(1);

function readArgs(argv) {
  const value = flag => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  return {
    snapshot: value('--snapshot'),
    route: value('--route'),
    save: value('--save'),
    compareWith: value('--compare'),
    check: value('--check'),
    writeBaseline: value('--write-baseline'),
  };
}

async function exportRecords(snapshot) {
  const require = createRequire(import.meta.url);
  const nextBin = require.resolve('next/dist/bin/next');
  const args = [nextBin, 'analyze', 'export', ...(snapshot ? ['--snapshot', snapshot] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const records = [];
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line) continue;
    const record = JSON.parse(line);
    // Modules and route entries are most of the export and none of the sizes.
    if (record.type !== 'module' && record.type !== 'route') records.push(record);
  }
  const code = await exited;
  if (code !== 0) {
    throw new Error(
      `next analyze export exited ${code}; run \`pnpm analyze --output --snapshot <name>\` first`,
    );
  }
  return records;
}

async function main() {
  const { snapshot, route, save, compareWith, check, writeBaseline } = readArgs(
    process.argv.slice(2),
  );
  const routes = summarize(await exportRecords(snapshot));
  if (Object.keys(routes).length === 0) {
    console.error('No client routes in the analyzer export.');
    return 1;
  }

  if (save) {
    writeFileSync(save, `${JSON.stringify(routes, null, 2)}\n`);
    console.log(`Saved ${Object.keys(routes).length} routes to ${save}`);
  }

  if (writeBaseline) {
    writeFileSync(
      writeBaseline,
      `${JSON.stringify(toBaseline(routes), null, 2)}
`,
    );
    console.log(`bundle baseline written: ${Object.keys(routes).length} routes`);
    return 0;
  }

  if (check) {
    const result = checkAgainstBaseline(routes, JSON.parse(readFileSync(check, 'utf8')));
    for (const r of result.grown) {
      console.error(
        `GREW  ${r.route}: ${r.beforeKb} -> ${r.afterKb} KB (+${r.deltaKb}, over ${TOLERANCE_KB})`,
      );
    }
    for (const r of result.added)
      console.error(`NEW   ${r.route}: ${r.afterKb} KB, not in the baseline`);
    for (const r of result.removed) console.log(`GONE  ${r}: in the baseline only`);
    if (!result.ok) {
      console.error(
        'Initial client JS grew. Find why with `bundle:report --route <route>`; if it is ' +
          'intended, `pnpm --filter @foodwaste/web snapshot:bundle` and commit the diff.',
      );
      return 1;
    }
    console.log(
      `bundle: ${Object.keys(routes).length} routes within ${TOLERANCE_KB} KB of the baseline`,
    );
    return 0;
  }

  if (compareWith) {
    const base = JSON.parse(readFileSync(compareWith, 'utf8'));
    console.log('route\tbefore KB\tafter KB\tdelta KB');
    for (const row of compare(base, routes)) {
      if (row.delta === 0) continue;
      const fmt = n => (n === null ? '-' : kb(n));
      console.log(`${row.route}\t${fmt(row.before)}\t${fmt(row.after)}\t${kb(row.delta)}`);
    }
    return 0;
  }

  const rows = Object.entries(routes)
    .filter(([name]) => !route || name === route)
    .sort((a, b) => b[1].raw - a[1].raw);
  console.log('route\tinitial raw KB\tcompressed KB\tlazy raw KB');
  for (const [name, s] of rows) {
    console.log(`${name}\t${kb(s.raw)}\t${kb(s.compressed)}\t${kb(s.lazyRaw)}`);
    if (route) {
      const top = Object.entries(s.packages)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15);
      for (const [pkg, size] of top) console.log(`  ${pkg}\t${kb(size)}`);
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  main().then(
    code => process.exit(code),
    error => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
