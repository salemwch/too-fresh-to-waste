/**
 * The cancel and issue-report error codes are declared once, in
 * `@foodwaste/shared` (`ORDER_ISSUE_ERROR_CODES`, `ORDER_CANCEL_ERROR_CODES`),
 * and the mobile app maps each one to its own copy through a typed `Record`.
 * This is the backend half of that chain (.claude/rules/registration-chains.md):
 * every shared code must be a real catalog code with a message in all three
 * languages, or the app would be translating a code the API never sends while
 * the API sends one the app does not know.
 *
 * Two layers: the `readonly ErrorCode[]` annotation fails `check:ts` when a
 * shared code is not a catalog key, and the assertions below fail the run.
 */

import { ORDER_CANCEL_ERROR_CODES, ORDER_ISSUE_ERROR_CODES } from '@foodwaste/shared';

import { AR } from '../../common/errors/catalog/ar';
import { EN, type ErrorCode } from '../../common/errors/catalog/en';
import { FR } from '../../common/errors/catalog/fr';

const SHARED_CODES: readonly ErrorCode[] = [
  ...ORDER_ISSUE_ERROR_CODES,
  ...ORDER_CANCEL_ERROR_CODES,
];

const CATALOGS: ReadonlyArray<[string, Readonly<Record<string, string>>]> = [
  ['en', EN],
  ['fr', FR],
  ['ar', AR],
];

describe('order issue and cancel error codes: shared list vs backend catalogs', () => {
  it('has codes to check (an empty import would pass every row vacuously)', () => {
    expect(ORDER_ISSUE_ERROR_CODES.length).toBeGreaterThan(0);
    expect(ORDER_CANCEL_ERROR_CODES.length).toBeGreaterThan(0);
  });

  describe.each(CATALOGS)('%s catalog', (_locale, catalog) => {
    it.each(SHARED_CODES)('has a message for %s', code => {
      expect(Object.prototype.hasOwnProperty.call(catalog, code)).toBe(true);
      const message = catalog[code];
      expect(typeof message).toBe('string');
      expect((message ?? '').trim()).not.toBe('');
    });
  });

  it('every ORDER_ISSUE_* code in the catalog is in the shared list', () => {
    // The other direction: a report code added to the API but not to the
    // shared list would reach the app as an unknown code (generic message).
    const catalogReportCodes = Object.keys(EN).filter(code => code.startsWith('ORDER_ISSUE_'));
    expect([...catalogReportCodes].sort()).toEqual([...ORDER_ISSUE_ERROR_CODES].sort());
  });
});
