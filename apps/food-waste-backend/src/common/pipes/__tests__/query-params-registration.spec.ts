/**
 * Every `page`, `limit` and `days` query parameter is read with
 * `@PageQuery()`, `@LimitQuery()` or `@DaysQuery()`, never with a plain
 * `@Query('page' | 'limit' | 'days', ...)`.
 *
 * A plain `@Query` typed `number` reaches its pipes as `+value`: `ParseIntPipe`
 * took 0 and negatives, `Number(...)` let NaN reach `$limit` and `new Date`,
 * and `limit=0` meant "no limit" to MongoDB. A route added with a plain one
 * fails here instead of in production.
 *
 * Reads the controllers' source: a registration check, like the Semgrep rules,
 * not a behaviour test (`test/http/query-params-routes-http.spec.ts` is that).
 */

import * as fs from 'fs';
import * as path from 'path';

const SRC = path.resolve(__dirname, '../../..');

/**
 * Plain readers not converted yet, with why. Shrink it; never grow it.
 * Keys are `<file relative to src>:<parameter>`.
 */
const PENDING: Readonly<Record<string, string>> = {
  'geolocation/controllers/geolocation.controller.ts:limit':
    'Geolocation is being changed in parallel (its own query number pipe); converted with it.',
  'geolocation/controllers/user-location.controller.ts:limit':
    'Geolocation is being changed in parallel (its own query number pipe); converted with it.',
  'admin/controllers/admin-analytics.controller.ts:days':
    'Checked by validateDaysParameter (1..365, DAYS_OUT_OF_RANGE); move to @DaysQuery.',
  'admin/controllers/establishment-management.controller.ts:days':
    'Outside the 2026-12-07 scope; move to @DaysQuery.',
  'reviews/reviews.controller.ts:days':
    'Outside the 2026-12-07 scope (ParseIntPipe takes 0 and negatives); move to @DaysQuery.',
};

const controllers = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : controllers(full);
    }
    return entry.name.endsWith('.controller.ts') ? [full] : [];
  });

const PLAIN_READER = /@Query\(\s*['"](page|limit|days)['"]/g;

describe('page, limit and days query parameters', () => {
  const files = controllers(SRC);
  const plain = files.flatMap(file => {
    const source = fs.readFileSync(file, 'utf8');
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    return [...source.matchAll(PLAIN_READER)].map(match => `${relative}:${match[1]}`);
  });

  it('reads the controllers (the scan finds them)', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some(file => fs.readFileSync(file, 'utf8').includes('@LimitQuery('))).toBe(true);
  });

  it('are read with @PageQuery / @LimitQuery / @DaysQuery outside the pending list', () => {
    expect(plain.filter(site => !(site in PENDING))).toEqual([]);
  });
});
