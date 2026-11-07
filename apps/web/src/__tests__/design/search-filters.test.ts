/**
 * Every in-memory list filter uses the shared search rules (@foodwaste/shared
 * `matchesSearch` / `matchesSearchFields`), so it forgives spelling exactly as
 * the server does: "msaken" finds "M'saken", identifiers match as typed
 * (2026-10-18).
 *
 * The rules themselves are tested in packages/shared. This checks the wiring
 * the review found untested: each page filters through them, with the right
 * values literal, and no filter goes back to a plain `toLowerCase().includes`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** file -> what its filter must contain (whitespace ignored). */
const SITES: Record<string, string[]> = {
  'app/[locale]/(admin)/admin/drivers/page.tsx': [
    'matchesSearchFields(',
    'd.firstName,',
    'd.lastName,',
    '{ literal: d.email }',
  ],
  'app/[locale]/(admin)/admin/organizations/page.tsx': ['matchesSearch(o.name, search)'],
  'components/dashboard/admin/activity-feed.tsx': ['matchesSearch(label, search)'],
  'components/dashboard/merchant/inventory/inventory-page.tsx': [
    'matchesSearch(item.name, search)',
  ],
  // The merchant offers page searches on the server since 2026-11-08
  // (`GET /offers/my-offers?search=`, the backend's words search), so it has
  // no in-memory filter left to check here.
  'components/dashboard/merchant/orders/orders-page.tsx': [
    'matchesSearchFields(',
    'getCustomerName(o.customerId)',
    '{ literal: o.orderNumber }',
  ],
};

/** A filter on what someone typed, compared the old way. */
const PLAIN_FILTER =
  /\.toLowerCase\(\)\.(?:includes|startsWith|indexOf)\(\s*(?:search|query|q|term|searchTerm|keyword)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const compact = (text: string) => text.replace(/\s+/g, '');

describe('in-memory search filters use the shared rules', () => {
  const files = sourceFiles(SRC).map(file => ({
    name: relative(SRC, file).replaceAll('\\', '/'),
    code: readFileSync(file, 'utf8'),
  }));

  it.each(Object.entries(SITES))('%s filters with the shared rules', (name, parts) => {
    const file = files.find(f => f.name === name);
    expect(file).toBeDefined();
    for (const part of parts) expect(compact(file!.code)).toContain(compact(part));
  });

  it('no filter compares what was typed with toLowerCase().includes', () => {
    const offenders = files.filter(f => PLAIN_FILTER.test(f.code)).map(f => f.name);
    expect(offenders).toEqual([]);
  });
});
