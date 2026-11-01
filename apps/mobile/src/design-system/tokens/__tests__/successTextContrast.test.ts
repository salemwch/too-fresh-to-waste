/**
 * E25 regression gate: SUCCESS_TEXT must pass AA on every surface it sits on.
 *
 * OrderSuccessModal renders success-tinted banners with a text colour that
 * was #059669 at 3.60 on #F0FDF4, failing WCAG 2.1 AA. Fixed to success[600]
 * (#1B5E20). This test locks that fix. CheckoutScreen had the same banner
 * until design C (DESIGN.md §19-E44) removed it on 2026-10-28.
 */

import { contrastRatio } from '@/test-utils/contrast';

import { colorTokens } from '../colors';

const AA_TEXT = 4.5;

const SUCCESS_TEXT = colorTokens.base.success[600];
const SUCCESS_SURFACE = '#F0FDF4';
const SUCCESS_TINT = '#D1FAE5';

describe('E25: success text on success surfaces', () => {
  it('passes AA on SUCCESS_SURFACE (#F0FDF4)', () => {
    const ratio = contrastRatio(SUCCESS_TEXT, SUCCESS_SURFACE);
    expect(ratio).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('passes AA on SUCCESS_TINT (#D1FAE5)', () => {
    const ratio = contrastRatio(SUCCESS_TEXT, SUCCESS_TINT);
    expect(ratio).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('would fail with the old value (#059669)', () => {
    const OLD_VALUE = '#059669';
    expect(contrastRatio(OLD_VALUE, SUCCESS_SURFACE)).toBeLessThan(AA_TEXT);
    expect(contrastRatio(OLD_VALUE, SUCCESS_TINT)).toBeLessThan(AA_TEXT);
  });
});
