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
 *   ... bundle:report --records export.jsonl                            a saved export
 *   ... bundle:report --save before.json                                keep a summary
 *   ... bundle:report --compare before.json                             deltas per route
 *   pnpm --filter @foodwaste/web check:bundle      analyze + fail on growth past the baseline
 *   pnpm --filter @foodwaste/web snapshot:bundle   analyze + rewrite scripts/bundle-baseline.json
 *
 * Input: `--snapshot <name>` or `--records <file.jsonl>`, not both; with neither,
 * the latest snapshot. A records file is `next analyze export` output saved from
 * bash (UTF-8, no BOM), so a past export can be checked again offline.
 * Action: at most one of `--check <baseline>`, `--write-baseline <file>` and
 * `--compare <summary>`; with none, the route listing, which `--route` narrows
 * to one route and its top packages. `--save <file>` writes the summary and goes
 * with any of them. An unknown flag, a flag with no value, two actions, two
 * inputs or a `--route` the export does not have exits 1 with one line on stderr.
 *
 * Raw bytes are the yardstick: they matched production exactly, while the
 * analyzer's compressed size is an estimate (499 KB vs 405 KB gzip served).
 * Decision in .claude/work/web-performance.md (2026-10-27).
 */
import { spawn } from 'node:child_process';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** The export format this was written against; another one fails loudly. */
export const SCHEMA_VERSION = 1;

/**
 * The group kinds the export uses. Only `async` makes a chunk lazy; the others
 * load with the route. A kind not listed here fails: guessing either way would
 * move bytes between initial and lazy without anyone noticing.
 */
export const GROUP_KINDS = new Set(['async', 'bootstrap', 'render_dependent']);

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

/** A JSON object: what `JSON.parse` gives for `{...}`, not an array or a Map. */
function isPlainObject(value) {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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
 * raw bytes each package contributes to the initial load. Anything it was not
 * written for (no meta record, another schema, an unknown record type or group
 * kind, a route whose chunks have no sized parts) throws rather than counting
 * as zero: a gate that under-counts passes every regression.
 */
export function summarize(records) {
  const clientOutputs = new Map();
  const lazyOutputs = new Map();
  const eagerOutputs = new Map();
  const parts = new Map();
  const add = (map, key, value) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(value);
  let sawMeta = false;

  for (const record of records) {
    switch (record.type) {
      case 'meta':
        // Two exports joined into one file would count every part twice.
        if (sawMeta) throw new Error('analyzer export has a second meta record');
        if (record.schema_version !== SCHEMA_VERSION) {
          throw new Error(
            `next analyze export schema ${record.schema_version}, this script reads ${SCHEMA_VERSION}`,
          );
        }
        sawMeta = true;
        break;
      case 'output':
        if (isClientChunk(record.filename)) add(clientOutputs, record.route, record.filename);
        break;
      case 'group':
        if (!GROUP_KINDS.has(record.kind)) {
          throw new Error(
            `analyzer group kind "${record.kind}" is not one of ${[...GROUP_KINDS].join(', ')}`,
          );
        }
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
      case 'module':
      case 'route':
        // The module graph and route entries: most of the export, none of the sizes.
        break;
      default:
        throw new Error(`analyzer record type "${record.type}" is not one this script reads`);
    }
  }
  if (!sawMeta) {
    throw new Error('analyzer export has no meta record, so its schema is unknown');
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
    if (summary.raw + summary.lazyRaw === 0) {
      throw new Error(
        `route ${route} has client chunks but no sized parts; did the export change?`,
      );
    }
    routes[route] = summary;
  }
  return routes;
}

/**
 * Routes in either summary, with the change in initial raw bytes. `base` is a
 * `--save` file; a baseline (KB numbers) passed by mistake throws here.
 */
export function compare(base, current) {
  if (!isPlainObject(base)) throw new Error('compare file is not a --save summary');
  for (const [route, summary] of Object.entries(base)) {
    if (!Number.isFinite(summary?.raw)) {
      throw new Error(`compare entry ${route} has no numeric raw size; is it a baseline file?`);
    }
  }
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
 * Routes that grew past the baseline by more than the tolerance, routes the
 * baseline has never seen (a new page's size is reviewed once, like any other
 * growth), and routes that left (a page dropping out of the build is never
 * silent; the baseline is rewritten on purpose). The baseline must be route ->
 * KB; a `--save` summary passed by mistake throws, naming the first bad route.
 */
export function checkAgainstBaseline(routes, baseline, toleranceKb = TOLERANCE_KB) {
  if (!isPlainObject(baseline)) throw new Error('baseline is not an object of route -> KB');
  for (const [route, sizeKb] of Object.entries(baseline)) {
    if (!Number.isFinite(sizeKb) || sizeKb < 0) {
      const shown = JSON.stringify(sizeKb)?.slice(0, 80);
      throw new Error(
        `baseline entry ${route} is ${shown}, not a size in KB; is it a --save summary?`,
      );
    }
  }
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
  return {
    grown,
    added,
    removed,
    ok: grown.length === 0 && added.length === 0 && removed.length === 0,
  };
}

const kb = n => (n / 1024).toFixed(1);

/** The actions that each decide the output; at most one per run. */
const ACTIONS = ['check', 'write-baseline', 'compare'];

/**
 * The command line, refused (thrown) when it is not one coherent request: a
 * typo in `check:bundle` must fail, not print a listing and exit 0.
 */
function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      snapshot: { type: 'string' },
      records: { type: 'string' },
      route: { type: 'string' },
      save: { type: 'string' },
      check: { type: 'string' },
      'write-baseline': { type: 'string' },
      compare: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.snapshot !== undefined && values.records !== undefined) {
    throw new Error('--snapshot and --records are two inputs; pass one');
  }
  const actions = ACTIONS.filter(name => values[name] !== undefined);
  if (actions.length > 1) {
    throw new Error(`${actions.map(name => `--${name}`).join(' and ')} cannot be combined`);
  }
  const [action] = actions;
  if (action !== undefined && values.route !== undefined) {
    throw new Error(`--route narrows the listing; it does nothing with --${action}`);
  }
  return {
    snapshot: values.snapshot,
    records: values.records,
    route: values.route,
    save: values.save,
    action: action === undefined ? null : { name: action, file: values[action] },
  };
}

/**
 * A UTF-8 byte order mark, which PowerShell's `Out-File -Encoding utf8` and
 * `Set-Content` write; `JSON.parse` refuses it as an unexpected token.
 */
const stripBom = text => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/** A JSON file written by this script or by hand. */
const readJson = path => JSON.parse(stripBom(readFileSync(path, 'utf8')));

/** JSON Lines into records, without the module and route entries nothing sizes. */
async function readRecords(lines) {
  const records = [];
  let first = true;
  for await (const raw of lines) {
    const line = first ? stripBom(raw) : raw;
    first = false;
    if (!line) continue;
    const record = JSON.parse(line);
    if (record.type !== 'module' && record.type !== 'route') records.push(record);
  }
  return records;
}

/** A saved `next analyze export` stream. */
async function recordsFromFile(path) {
  const result = await readRecords(
    createInterface({ input: createReadStream(path), crlfDelay: Infinity }),
  );
  return result;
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
  const records = await readRecords(createInterface({ input: child.stdout }));
  const code = await exited;
  if (code !== 0) {
    throw new Error(
      `next analyze export exited ${code}; run \`pnpm analyze --output --snapshot <name>\` first`,
    );
  }
  return records;
}

async function main(argv) {
  const { snapshot, records, route, save, action } = parseCliArgs(argv);
  const routes = summarize(
    records === undefined ? await exportRecords(snapshot) : await recordsFromFile(records),
  );
  if (Object.keys(routes).length === 0) {
    console.error('No client routes in the analyzer export.');
    return 1;
  }
  if (route !== undefined && !Object.hasOwn(routes, route)) {
    throw new Error(`route ${route} is not in the export; \`bundle:report\` lists them`);
  }

  if (save) {
    writeFileSync(save, `${JSON.stringify(routes, null, 2)}\n`);
    console.log(`Saved ${Object.keys(routes).length} routes to ${save}`);
  }

  if (action?.name === 'write-baseline') {
    writeFileSync(action.file, `${JSON.stringify(toBaseline(routes), null, 2)}\n`);
    console.log(`bundle baseline written: ${Object.keys(routes).length} routes`);
    return 0;
  }

  if (action?.name === 'check') {
    const result = checkAgainstBaseline(routes, readJson(action.file));
    for (const r of result.grown) {
      console.error(
        `GREW  ${r.route}: ${r.beforeKb} -> ${r.afterKb} KB (+${r.deltaKb}, over ${TOLERANCE_KB})`,
      );
    }
    for (const r of result.added)
      console.error(`NEW   ${r.route}: ${r.afterKb} KB, not in the baseline`);
    for (const r of result.removed) console.error(`GONE  ${r}: in the baseline only`);
    if (!result.ok) {
      console.error(
        'Initial client JS no longer matches the baseline. Find why with ' +
          '`bundle:report --route <route>`; if it is intended, ' +
          '`pnpm --filter @foodwaste/web snapshot:bundle` and commit the diff.',
      );
      return 1;
    }
    console.log(
      `bundle: ${Object.keys(routes).length} routes within ${TOLERANCE_KB} KB of the baseline`,
    );
    return 0;
  }

  if (action?.name === 'compare') {
    const changes = compare(readJson(action.file), routes);
    console.log('route\tbefore KB\tafter KB\tdelta KB');
    for (const row of changes) {
      if (row.delta === 0) continue;
      const fmt = n => (n === null ? '-' : kb(n));
      console.log(`${row.route}\t${fmt(row.before)}\t${fmt(row.after)}\t${kb(row.delta)}`);
    }
    return 0;
  }

  const rows = Object.entries(routes)
    .filter(([name]) => route === undefined || name === route)
    .sort((a, b) => b[1].raw - a[1].raw);
  console.log('route\tinitial raw KB\tcompressed KB\tlazy raw KB');
  for (const [name, s] of rows) {
    console.log(`${name}\t${kb(s.raw)}\t${kb(s.compressed)}\t${kb(s.lazyRaw)}`);
    if (route !== undefined) {
      const top = Object.entries(s.packages)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15);
      for (const [pkg, size] of top) console.log(`  ${pkg}\t${kb(size)}`);
    }
  }
  return 0;
}

// Runs only as the entry point (Node 24); importing it, as the tests do, runs nothing.
if (import.meta.main) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      // One line whatever the source: parseArgs spreads some messages over three.
      console.error(error.message.replace(/\s*\n\s*/g, ' '));
      process.exit(1);
    },
  );
}
