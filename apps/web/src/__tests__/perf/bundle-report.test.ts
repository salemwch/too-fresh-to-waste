/**
 * The bundle report decides which chunks a route downloads first. If it counts
 * a lazy chunk as initial, a `next/dynamic` change looks like it saved nothing;
 * if it drops a bootstrap chunk, a route can grow without the number moving.
 * Both rules are tested here against hand-built analyzer records.
 */

import {
  SCHEMA_VERSION,
  compare,
  isClientChunk,
  packageOf,
  summarize,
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
    expect(summarize([])).toEqual({});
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

  it('refuses an export in a schema it was not written for', () => {
    expect(() => summarize([{ type: 'meta', schema_version: SCHEMA_VERSION + 1 }])).toThrow(
      /schema 2, this script reads 1/,
    );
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
});
