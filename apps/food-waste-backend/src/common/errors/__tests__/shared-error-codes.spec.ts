/**
 * The error codes clients map to their own copy are declared once, in
 * `@foodwaste/shared`, and each app maps them through a typed `Record`. This
 * is the backend half of that chain (.claude/rules/registration-chains.md):
 * every shared code must be a real catalog code with a message in all three
 * languages, or the app would be translating a code the API never sends while
 * the API sends one the app does not know.
 *
 * Two layers: the `readonly ErrorCode[]` annotation fails `check:ts` when a
 * shared code is not a catalog key, and the assertions below fail the run.
 * Which codes a route actually throws is each list's own spec (for the
 * review create path, `reviews/__tests__/review-create-error-codes.spec.ts`;
 * for the publish gate, `offers/__tests__/publish-gate-codes.spec.ts`).
 */

import {
  ACCOUNT_DELETION_ERROR_CODES,
  BULK_OFFER_REFUSAL_CODES,
  DAY_FAILURE_CODES,
  DELIVERY_CODE_ERROR_CODES,
  DONATION_CHOICE_ERROR_CODES,
  DRIVER_REPORT_ERROR_CODES,
  ESTABLISHMENT_LOCATION_ERROR_CODES,
  FEATURE_SWITCH_ERROR_CODES,
  MFA_SETTINGS_ERROR_CODES,
  NOTIFICATION_COPY_ERROR_CODES,
  NOTIFICATION_PREVIEW_ERROR_CODES,
  ORDER_CANCEL_ERROR_CODES,
  ORDER_ISSUE_API_ERROR_CODES,
  ORDER_ISSUE_ERROR_CODES,
  ORDER_NOT_CANCELLABLE_CODES,
  PUBLISH_GATE_ERROR_CODES,
  REVIEW_CREATE_ERROR_CODES,
  SESSION_SIGN_OUT_ERROR_CODES,
  SHOP_TRADING_BLOCK_CODES,
} from '@foodwaste/shared';

import { AR } from '../catalog/ar';
import { EN, type ErrorCode } from '../catalog/en';
import { FR } from '../catalog/fr';

const SHARED_LISTS: ReadonlyArray<[string, readonly ErrorCode[]]> = [
  ['ORDER_ISSUE_ERROR_CODES', ORDER_ISSUE_ERROR_CODES],
  ['ORDER_ISSUE_API_ERROR_CODES', ORDER_ISSUE_API_ERROR_CODES],
  ['ORDER_CANCEL_ERROR_CODES', ORDER_CANCEL_ERROR_CODES],
  ['ORDER_NOT_CANCELLABLE_CODES', ORDER_NOT_CANCELLABLE_CODES],
  ['REVIEW_CREATE_ERROR_CODES', REVIEW_CREATE_ERROR_CODES],
  ['BULK_OFFER_REFUSAL_CODES', BULK_OFFER_REFUSAL_CODES],
  ['NOTIFICATION_COPY_ERROR_CODES', NOTIFICATION_COPY_ERROR_CODES],
  ['NOTIFICATION_PREVIEW_ERROR_CODES', NOTIFICATION_PREVIEW_ERROR_CODES],
  ['DELIVERY_CODE_ERROR_CODES', DELIVERY_CODE_ERROR_CODES],
  ['DRIVER_REPORT_ERROR_CODES', DRIVER_REPORT_ERROR_CODES],
  ['FEATURE_SWITCH_ERROR_CODES', FEATURE_SWITCH_ERROR_CODES],
  ['MFA_SETTINGS_ERROR_CODES', MFA_SETTINGS_ERROR_CODES],
  ['ESTABLISHMENT_LOCATION_ERROR_CODES', ESTABLISHMENT_LOCATION_ERROR_CODES],
  ['SESSION_SIGN_OUT_ERROR_CODES', SESSION_SIGN_OUT_ERROR_CODES],
  ['ACCOUNT_DELETION_ERROR_CODES', ACCOUNT_DELETION_ERROR_CODES],
  ['PUBLISH_GATE_ERROR_CODES', PUBLISH_GATE_ERROR_CODES],
  ['SHOP_TRADING_BLOCK_CODES', SHOP_TRADING_BLOCK_CODES],
  ['DAY_FAILURE_CODES', DAY_FAILURE_CODES],
  ['DONATION_CHOICE_ERROR_CODES', DONATION_CHOICE_ERROR_CODES],
];

const SHARED_CODES = [...new Set(SHARED_LISTS.flatMap(([, codes]) => codes))];

const CATALOGS: ReadonlyArray<[string, Readonly<Record<string, string>>]> = [
  ['en', EN],
  ['fr', FR],
  ['ar', AR],
];

describe('error codes shared with the clients vs backend catalogs', () => {
  it.each(SHARED_LISTS)('%s has codes to check (an empty import passes vacuously)', (_, codes) => {
    expect(codes.length).toBeGreaterThan(0);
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

  it('every NOTIFICATION_COPY_* code is in the shared list the web admin maps', () => {
    // The other direction: a wording rule added to the guard but not to the
    // shared list would reach the editor as an unknown code (the server's text).
    const catalogCopyCodes = Object.keys(EN).filter(code => code.startsWith('NOTIFICATION_COPY_'));
    expect([...catalogCopyCodes].sort()).toEqual([...NOTIFICATION_COPY_ERROR_CODES].sort());
  });
});
