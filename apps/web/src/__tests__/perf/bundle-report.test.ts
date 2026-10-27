/**
 * The bundle report decides which chunks a route downloads first. If it counts
 * a lazy chunk as initial, a `next/dynamic` change looks like it saved nothing;
 * if it drops a bootstrap chunk, a route can grow without the number moving.
 * Both rules are tested here against hand-built analyzer records, and the CLI
 * is run for real (`--records`) so the gate's exit code is what is asserted.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  GROUP_KINDS,
  SCHEMA_VERSION,
  TOLERANCE_KB,
  checkAgainstBaseline,
  compare,
  isClientChunk,
  packageOf,
  summarize,
  toBaseline,
} from '../../../scripts/bundle-report.mjs';

const HOME = '/[locale]';
const LOGIN = '/[locale]/login';
const client = (name: string) => `[client-fs]/_next/static/immutable/chunks/${name}.js`;
const server = (name: string) => `[output]/apps/web/.next/server/chunks/ssr/${name}.js`;

const meta = { type: 'meta', schema_version: SCHEMA_VERSION };
const output = (route: string, filename: string) => ({ type: 'output', route, filename });
const group = (route: string, kind: string, outputs: string[]) => ({
  type: 'group',
  route,
  kind,
  outputs,
});
const part = (
  route: string,
  filename: string,
  source_path: string,
  size: number,
  compressed_size = Math.round(size / 3),
) => ({ type: 'part', route, filename, source_path, size, compressed_size });

describe('isClientChunk', () => {
  it.each([
    [client('a'), true],
    ['[client-fs]/_next/static/chunks/a.js', true],
    [server('a'), false],
    ['[client-fs]/_next/static/css/a.css', false],
    ['[client-fs]/_next/static/media/font.woff2', false],
  ])('%s -> %s', (filename, expected) => {
    expect(isClientChunk(filename)).toBe(expected);
  });
});

describe('packageOf', () => {
  it.each([
    ['[project]/node_modules/recharts/es6/chart/LineChart.js', 'recharts'],
    ['[project]/node_modules/@sentry/core/build/esm/index.js', '@sentry/core'],
    ['[project]/node_modules/.pnpm/axios@1.13.2/node_modules/axios/lib/axios.js', 'axios'],
    [
      '[project]/node_modules/.pnpm/@tanstack+query-core@5.90.0/node_modules/@tanstack/query-core/build/modern/index.js',
      '@tanstack/query-core',
    ],
    // A package nested in another's node_modules is the inner one.
    ['[project]/node_modules/recharts/node_modules/d3-shape/src/line.js', 'd3-shape'],
    [
      '[project]/apps/web/src/components/dashboard/merchant/trend-chart.tsx',
      'app:components/dashboard',
    ],
    ['[project]/apps/web/src/middleware.ts', 'app:middleware'],
    ['[project]/packages/shared/dist/index.js', 'packages/shared'],
    ['', ''],
  ])('%s -> %s', (source, expected) => {
    expect(packageOf(source)).toBe(expected);
  });
});

describe('summarize', () => {
  it('returns no routes for an export with no client chunks', () => {
    expect(summarize([meta])).toEqual({});
    expect(
      summarize([meta, output(HOME, server('ssr')), part(HOME, server('ssr'), 'x.js', 500)]),
    ).toEqual({});
  });

  it('sums every part of the route client chunks, and only of that route', () => {
    const routes = summarize([
      meta,
      output(HOME, client('main')),
      output(HOME, client('page')),
      output(LOGIN, client('main')),
      part(HOME, client('main'), '[project]/node_modules/next/dist/client/index.js', 1000, 300),
      part(HOME, client('main'), '[project]/node_modules/axios/lib/axios.js', 200, 80),
      part(HOME, client('page'), '[project]/apps/web/src/app/page.tsx', 50, 20),
      part(LOGIN, client('main'), '[project]/node_modules/next/dist/client/index.js', 1000, 300),
    ]);

    expect(routes[HOME]).toEqual({
      raw: 1250,
      compressed: 400,
      lazyRaw: 0,
      packages: { next: 1000, axios: 200, 'app:app/page': 50 },
    });
    expect(routes[LOGIN]?.raw).toBe(1000);
  });

  it('counts a chunk reachable only through an async group as lazy, not initial', () => {
    const routes = summarize([
      meta,
      output(HOME, client('main')),
      output(HOME, client('chart')),
      group(HOME, 'bootstrap', [client('main')]),
      group(HOME, 'async', [client('chart')]),
      part(HOME, client('main'), '[project]/node_modules/next/x.js', 1000),
      part(HOME, client('chart'), '[project]/node_modules/recharts/x.js', 900),
    ]);

    expect(routes[HOME]).toMatchObject({ raw: 1000, lazyRaw: 900 });
    expect(routes[HOME]?.packages).not.toHaveProperty('recharts');
  });

  it('counts a chunk in both an async and a bootstrap group as initial: it loads first', () => {
    const routes = summarize([
      meta,
      output(HOME, client('shared')),
      group(HOME, 'async', [client('shared')]),
      group(HOME, 'bootstrap', [client('shared')]),
      part(HOME, client('shared'), '[project]/node_modules/sonner/x.js', 700),
    ]);

    expect(routes[HOME]).toMatchObject({ raw: 700, lazyRaw: 0 });
  });

  it('counts a chunk in both an async and a render_dependent group as initial', () => {
    const routes = summarize([
      meta,
      output(HOME, client('shared')),
      group(HOME, 'async', [client('shared')]),
      group(HOME, 'render_dependent', [client('shared')]),
      part(HOME, client('shared'), '[project]/node_modules/sonner/x.js', 700),
    ]);

    expect(routes[HOME]).toMatchObject({ raw: 700, lazyRaw: 0 });
  });

  it('treats a chunk lazy on one route as lazy there only', () => {
    const routes = summarize([
      meta,
      output(HOME, client('chart')),
      output(LOGIN, client('chart')),
      group(HOME, 'async', [client('chart')]),
      part(HOME, client('chart'), '[project]/node_modules/recharts/x.js', 900),
      part(LOGIN, client('chart'), '[project]/node_modules/recharts/x.js', 900),
    ]);

    expect(routes[HOME]?.raw).toBe(0);
    expect(routes[LOGIN]?.raw).toBe(900);
  });

  it('ignores server outputs inside a group', () => {
    const routes = summarize([
      meta,
      output(HOME, client('main')),
      group(HOME, 'async', [server('ssr-only'), client('main')]),
      group(HOME, 'bootstrap', [server('ssr-only')]),
      part(HOME, client('main'), '[project]/node_modules/next/x.js', 300),
    ]);

    expect(routes[HOME]).toMatchObject({ raw: 0, lazyRaw: 300 });
  });

  it('skips the module and route records a full export carries: they hold no sizes', () => {
    const routes = summarize([
      meta,
      { type: 'module', ident: 'x', path: 'x', dependencies: [] },
      { type: 'route', route: HOME, entries: [], coverage: {} },
      output(HOME, client('main')),
      part(HOME, client('main'), '[project]/node_modules/next/x.js', 300),
    ]);

    expect(routes[HOME]?.raw).toBe(300);
  });

  it('knows exactly the group kinds the export uses', () => {
    expect([...GROUP_KINDS].sort()).toEqual(['async', 'bootstrap', 'render_dependent']);
  });

  it('refuses an export in a schema it was not written for', () => {
    expect(() => summarize([{ type: 'meta', schema_version: SCHEMA_VERSION + 1 }])).toThrow(
      /schema 2, this script reads 1/,
    );
  });

  it('refuses an export with no meta record, whose schema it cannot know', () => {
    expect(() => summarize([])).toThrow(/no meta record/);
    expect(() =>
      summarize([
        output(HOME, client('main')),
        part(HOME, client('main'), '[project]/node_modules/next/x.js', 300),
      ]),
    ).toThrow(/no meta record/);
  });

  it('refuses a second meta record: two exports in one file would count every part twice', () => {
    expect(() =>
      summarize([
        meta,
        output(HOME, client('main')),
        part(HOME, client('main'), '[project]/node_modules/next/x.js', 300),
        meta,
      ]),
    ).toThrow(/second meta record/);
  });

  it('refuses a group kind it does not know instead of counting the chunk as initial', () => {
    expect(() =>
      summarize([meta, output(HOME, client('main')), group(HOME, 'prefetch', [client('main')])]),
    ).toThrow(/group kind "prefetch"/);
  });

  it('refuses a record type it does not know instead of skipping it', () => {
    expect(() => summarize([meta, { type: 'chunk', route: HOME }])).toThrow(/record type "chunk"/);
  });

  it('refuses a route whose client chunks have no sized parts (parts missing or renamed)', () => {
    expect(() =>
      summarize([
        meta,
        output(HOME, client('main')),
        output(LOGIN, client('main')),
        part(LOGIN, client('main'), '[project]/node_modules/next/x.js', 300),
        // The part names a chunk the output does not, so HOME sums to nothing.
        part(HOME, client('renamed'), '[project]/node_modules/next/x.js', 300),
      ]),
    ).toThrow(/route \/\[locale\] has client chunks but no sized parts/);
  });

  it.each([
    ['size', { size: undefined }],
    ['size', { size: Number.NaN }],
    ['size', { size: -1 }],
    ['compressed_size', { compressed_size: undefined }],
  ])('refuses a part with no valid %s instead of counting it as zero', (field, override) => {
    const broken = {
      ...part(HOME, client('main'), '[project]/node_modules/next/x.js', 10),
      ...override,
    };
    expect(() => summarize([meta, output(HOME, client('main')), broken])).toThrow(
      new RegExp(`no valid ${field}`),
    );
  });
});

describe('compare', () => {
  const entry = (raw: number) => ({ raw, compressed: 0, lazyRaw: 0, packages: {} });

  it('reports each route change, biggest saving first, new and removed routes included', () => {
    const rows = compare(
      { [HOME]: entry(1000), [LOGIN]: entry(800), '/old': entry(300) },
      { [HOME]: entry(1100), [LOGIN]: entry(500), '/new': entry(200) },
    );

    expect(rows).toEqual([
      { route: LOGIN, before: 800, after: 500, delta: -300 },
      { route: '/old', before: 300, after: null, delta: -300 },
      { route: HOME, before: 1000, after: 1100, delta: 100 },
      { route: '/new', before: null, after: 200, delta: 200 },
    ]);
  });

  it('reports an unchanged route with a zero delta', () => {
    expect(compare({ [HOME]: entry(1000) }, { [HOME]: entry(1000) })).toEqual([
      { route: HOME, before: 1000, after: 1000, delta: 0 },
    ]);
  });

  it.each([
    ['a baseline file (KB numbers)', { [HOME]: 1000 }],
    ['an entry with no raw', { [HOME]: { compressed: 1 } }],
    ['an entry whose raw is not a number', { [HOME]: { raw: '1000' } }],
    ['an entry whose raw is not finite', { [HOME]: { raw: Number.POSITIVE_INFINITY } }],
    ['a null entry', { [HOME]: null }],
  ])('refuses %s, naming the route', (_label, base) => {
    expect(() => compare(base, { [HOME]: entry(1000) })).toThrow(/\/\[locale\]/);
  });

  it.each([
    ['an array', []],
    ['null', null],
    ['a number', 5],
  ])('refuses a summary that is %s', (_label, base) => {
    expect(() => compare(base, { [HOME]: entry(1000) })).toThrow(/not a --save summary/);
  });
});

describe('checkAgainstBaseline', () => {
  const KB = 1024;
  const routes = (sizes: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(sizes).map(([route, kb]) => [
        route,
        { raw: kb * KB, compressed: 0, lazyRaw: 0, packages: {} },
      ]),
    );

  it('writes the baseline as KB with one decimal, routes in order', () => {
    expect(toBaseline(routes({ [LOGIN]: 1086.04, [HOME]: 1179.06 }))).toEqual({
      [HOME]: 1179.1,
      [LOGIN]: 1086,
    });
    expect(Object.keys(toBaseline(routes({ b: 1, a: 1 })))).toEqual(['a', 'b']);
  });

  it('passes a route that grew by exactly the tolerance, and fails one just past it', () => {
    const baseline = { [HOME]: 1000, [LOGIN]: 1000 };
    const result = checkAgainstBaseline(
      routes({ [HOME]: 1000 + TOLERANCE_KB, [LOGIN]: 1000 + TOLERANCE_KB + 0.1 }),
      baseline,
    );

    expect(result.ok).toBe(false);
    expect(result.grown).toEqual([
      { route: LOGIN, beforeKb: 1000, afterKb: 1020.1, deltaKb: 20.1 },
    ]);
  });

  it('catches the regression it was built from: axios back on the home page (+51 KB)', () => {
    const result = checkAgainstBaseline(routes({ [HOME]: 1179.1 + 51.4 }), { [HOME]: 1179.1 });

    expect(result.ok).toBe(false);
    expect(result.grown.map(r => r.route)).toEqual([HOME]);
  });

  it('never fails a route for shrinking', () => {
    expect(checkAgainstBaseline(routes({ [HOME]: 500 }), { [HOME]: 1179.1 }).ok).toBe(true);
  });

  it('passes a route of 0 KB in the baseline that is still 0 KB', () => {
    expect(checkAgainstBaseline(routes({ [HOME]: 0 }), { [HOME]: 0 }).ok).toBe(true);
  });

  it('fails a route the baseline has never seen, so a new page is sized once on purpose', () => {
    const result = checkAgainstBaseline(routes({ [HOME]: 1000, '/new': 10 }), { [HOME]: 1000 });

    expect(result.ok).toBe(false);
    expect(result.added).toEqual([{ route: '/new', afterKb: 10 }]);
  });

  it('fails a route that left, so the baseline is rewritten on purpose', () => {
    const result = checkAgainstBaseline(routes({ [HOME]: 1000 }), { [HOME]: 1000, '/old': 5 });

    expect(result).toEqual({ grown: [], added: [], removed: ['/old'], ok: false });
  });

  it.each([
    ['a --save summary (objects, not KB)', { [HOME]: { raw: 1000 } }],
    ['a string size', { [HOME]: '1000' }],
    ['a negative size', { [HOME]: -1 }],
    ['a NaN size', { [HOME]: Number.NaN }],
    ['an infinite size', { [HOME]: Number.POSITIVE_INFINITY }],
    ['a null size', { [HOME]: null }],
    ['an undefined size', { [HOME]: undefined }],
  ])('refuses a baseline with %s, naming the route', (_label, baseline) => {
    expect(() => checkAgainstBaseline(routes({ [HOME]: 1000 }), baseline)).toThrow(
      /baseline entry \/\[locale\]/,
    );
  });

  it.each([
    ['an array', [1000]],
    ['null', null],
    ['a number', 1000],
    ['a Map', new Map([[HOME, 1000]])],
  ])('refuses a baseline that is %s', (_label, baseline) => {
    expect(() => checkAgainstBaseline(routes({ [HOME]: 1000 }), baseline)).toThrow(
      /baseline is not an object/,
    );
  });
});

/*
 * The CLI is spawned with the same Node that runs Jest, reading the export from
 * a JSONL file (`--records`) instead of `next analyze export`, so each case is
 * the exit code and output `check:bundle` would really produce.
 */
describe('the CLI', () => {
  const SCRIPT = join(__dirname, '..', '..', '..', 'scripts', 'bundle-report.mjs');
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'bundle-report-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A full export as `next analyze export` streams it, one client chunk per route. */
  const exportOf = (sizesKb: Record<string, number>, head: object[] = [meta]) => [
    ...head,
    { type: 'module', ident: 'x', path: 'x', dependencies: [] },
    ...Object.entries(sizesKb).flatMap(([route, kb]) => [
      { type: 'route', route, entries: [], coverage: {} },
      output(route, client('main')),
      group(route, 'bootstrap', [client('main')]),
      part(route, client('main'), '[project]/node_modules/next/x.js', kb * 1024),
    ]),
  ];
  let fileCount = 0;
  const file = (content: unknown) => {
    fileCount += 1;
    const path = join(dir, `file-${fileCount}.json`);
    writeFileSync(
      path,
      Array.isArray(content)
        ? `${content.map(record => JSON.stringify(record)).join('\n')}\n`
        : JSON.stringify(content),
    );
    return path;
  };
  const run = (args: string[], script = SCRIPT) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  /** A refusal is exit 1 and one line on stderr, before anything is printed. */
  const expectRefusal = (result: ReturnType<typeof run>, message: RegExp) => {
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
    expect(result.stdout).toBe('');
  };

  it('passes a check where every route is within the tolerance', () => {
    const result = run([
      '--records',
      file(exportOf({ [HOME]: 1000 + TOLERANCE_KB })),
      '--check',
      file({ [HOME]: 1000 }),
    ]);

    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toMatch(/bundle: 1 routes within 20 KB of the baseline/);
  });

  it('fails a check where a route grew past the tolerance', () => {
    const result = run([
      '--records',
      file(exportOf({ [HOME]: 1100 })),
      '--check',
      file({ [HOME]: 1000 }),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/GREW +\/\[locale\]: 1000 -> 1100 KB \(\+100, over 20\)/);
  });

  it('fails a check where a route is not in the baseline', () => {
    const result = run([
      '--records',
      file(exportOf({ [HOME]: 1000, [LOGIN]: 500 })),
      '--check',
      file({ [HOME]: 1000 }),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/NEW +\/\[locale\]\/login: 500 KB, not in the baseline/);
  });

  it('fails a check where a baseline route is gone, on stderr', () => {
    const result = run([
      '--records',
      file(exportOf({ [HOME]: 1000 })),
      '--check',
      file({ [HOME]: 1000, [LOGIN]: 500 }),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/GONE +\/\[locale\]\/login: in the baseline only/);
    expect(result.stdout).toBe('');
  });

  it('refuses a --save summary passed as the baseline', () => {
    const records = file(exportOf({ [HOME]: 1000 }));
    const saved = join(dir, 'saved.json');
    expect(run(['--records', records, '--save', saved]).code).toBe(0);

    expectRefusal(run(['--records', records, '--check', saved]), /baseline entry \/\[locale\]/);
  });

  it('refuses a baseline passed to --compare', () => {
    expectRefusal(
      run(['--records', file(exportOf({ [HOME]: 1000 })), '--compare', file({ [HOME]: 1000 })]),
      /\/\[locale\] has no numeric raw size/,
    );
  });

  it('writes a baseline that the next check passes against', () => {
    const records = file(exportOf({ [HOME]: 1000, [LOGIN]: 500 }));
    const baseline = join(dir, 'baseline.json');

    const written = run(['--records', records, '--write-baseline', baseline]);

    expect(written).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({ [HOME]: 1000, [LOGIN]: 500 });
    expect(run(['--records', records, '--check', baseline]).code).toBe(0);
  });

  it('prints the change per route against a --save summary', () => {
    const saved = join(dir, 'before.json');
    expect(run(['--records', file(exportOf({ [HOME]: 1000 })), '--save', saved]).code).toBe(0);

    const result = run(['--records', file(exportOf({ [HOME]: 900 })), '--compare', saved]);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/\/\[locale\]\t1000\.0\t900\.0\t-100\.0/);
  });

  it('lists the top packages of the one route named with --route', () => {
    const result = run([
      '--records',
      file(exportOf({ [HOME]: 1000, [LOGIN]: 500 })),
      '--route',
      LOGIN,
    ]);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/\/\[locale\]\/login\t500\.0/);
    expect(result.stdout).toMatch(/ {2}next\t500\.0/);
    expect(result.stdout).not.toMatch(/\/\[locale\]\t/);
  });

  it.each([
    ['an unknown flag', ['--chek', 'x'], /Unknown option '--chek'/],
    ['a flag with no value', ['--check'], /'--check <value>' argument missing/],
    ['a flag whose value is another flag', ['--check', '--route', HOME], /ambiguous/],
    ['a stray argument', ['baseline.json'], /Unexpected argument 'baseline.json'/],
    [
      'two actions',
      ['--check', 'a.json', '--compare', 'b.json'],
      /--check and --compare cannot be combined/,
    ],
    [
      'check and write-baseline together',
      ['--check', 'a.json', '--write-baseline', 'b.json'],
      /--check and --write-baseline cannot be combined/,
    ],
    ['--route with an action', ['--check', 'a.json', '--route', HOME], /--route .* --check/],
    ['two sources', ['--snapshot', 'check'], /--snapshot and --records/],
  ])('refuses %s', (_label, args, message) => {
    expectRefusal(run(['--records', file(exportOf({ [HOME]: 1000 })), ...args]), message);
  });

  // `constructor` is on every object's prototype: an `in` check would let it through.
  it.each(['/[locale]/nope', 'constructor'])('refuses a --route %s not in the export', name => {
    expectRefusal(
      run(['--records', file(exportOf({ [HOME]: 1000 })), '--route', name]),
      new RegExp(`route ${name.replace(/[[\]/]/g, '\\$&')} is not in the export`),
    );
  });

  it('refuses an export with no meta record', () => {
    expectRefusal(
      run(['--records', file(exportOf({ [HOME]: 1000 }, [])), '--check', file({ [HOME]: 1000 })]),
      /no meta record/,
    );
  });

  it('refuses an export in another schema version', () => {
    expectRefusal(
      run([
        '--records',
        file(exportOf({ [HOME]: 1000 }, [{ ...meta, schema_version: SCHEMA_VERSION + 1 }])),
        '--check',
        file({ [HOME]: 1000 }),
      ]),
      /schema 2, this script reads 1/,
    );
  });

  /** PowerShell's `Out-File -Encoding utf8` starts the file with a byte order mark. */
  const withBom = (path: string) => {
    writeFileSync(path, `﻿${readFileSync(path, 'utf8')}`);
    return path;
  };

  it('reads a records file and a baseline that start with a byte order mark', () => {
    const result = run([
      '--records',
      withBom(file(exportOf({ [HOME]: 1000 }))),
      '--check',
      withBom(file({ [HOME]: 1000 })),
    ]);

    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  it('refuses two exports joined into one records file', () => {
    expectRefusal(
      run(['--records', file([...exportOf({ [HOME]: 500 }), ...exportOf({ [HOME]: 500 })])]),
      /second meta record/,
    );
  });

  it('refuses an export with no client routes', () => {
    expectRefusal(run(['--records', file([meta])]), /No client routes/);
  });

  it('checks for real when the checkout path has a space in it', () => {
    const checkout = join(dir, 'checkout with space', 'scripts');
    mkdirSync(checkout, { recursive: true });
    const script = join(checkout, 'bundle-report.mjs');
    copyFileSync(SCRIPT, script);

    const result = run(
      ['--records', file(exportOf({ [HOME]: 1100 })), '--check', file({ [HOME]: 1000 })],
      script,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/GREW +\/\[locale\]/);
  });
});
