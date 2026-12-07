/**
 * The "Price reduced" card label (`.claude/work/dynamic-pricing.md`, owner
 * 2026-12-06) is computed from `dynamicPricing.startPrice` beside `pricing`
 * (`isPriceReduced`). A list pipeline that projects `pricing: 1` without
 * `PRICE_REDUCED_PROJECTION` compiles, passes and silently never shows the
 * label, so this scans `src/` (specs left out) for every object literal
 * holding `pricing: 1`: each must spread `PRICE_REDUCED_PROJECTION`, or be
 * listed in `NOT_OFFER_CARDS` with the reason. A listed file that no longer
 * projects `pricing` fails too, so the list stays true.
 */
import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';

import { OfferType } from '@foodwaste/shared';
import * as ts from 'typescript';

import { OfferPresenter } from '../presenters/offer.presenter';
import { OfferStatus } from '../schemas/offer.schema';
import { isPriceReduced } from '../utils/price-reduced.util';

const SRC = join(__dirname, '..', '..');

/** Files whose `pricing: 1` is not an offer card, and why. */
const NOT_OFFER_CARDS: Record<string, string> = {
  'availability/utils/default-bag-listing.util.ts': 'a bag listing, not an offer',
  'loyalty/services/owed-order-points.service.ts': "an order's pricing, not an offer",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

const propertyName = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

/** Each object literal holding `pricing: 1`, as `file:line`, and whether it spreads the projection. */
function pricingProjections(): Array<{ file: string; at: string; spreads: boolean }> {
  return sourceFiles(SRC).flatMap(path => {
    const file = relative(SRC, path).split(sep).join('/');
    const source = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const found: Array<{ file: string; at: string; spreads: boolean }> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const projectsPricing = node.properties.some(
          p =>
            ts.isPropertyAssignment(p) &&
            propertyName(p.name) === 'pricing' &&
            ts.isNumericLiteral(p.initializer) &&
            p.initializer.text === '1',
        );
        if (projectsPricing) {
          const spreads = node.properties.some(
            p =>
              ts.isSpreadAssignment(p) &&
              ts.isIdentifier(p.expression) &&
              p.expression.text === 'PRICE_REDUCED_PROJECTION',
          );
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          found.push({ file, at: `${file}:${line}`, spreads });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

describe('Price reduced: every offer card pipeline projects the start price', () => {
  const projections = pricingProjections();

  it('finds the card pipelines it guards (the scan is not blind)', () => {
    // offers.service (4) and proximity-search (2) at the time of writing.
    expect(projections.filter(p => p.spreads).length).toBeGreaterThanOrEqual(6);
  });

  it('every `pricing: 1` spreads PRICE_REDUCED_PROJECTION, or is listed as not a card', () => {
    const missing = projections
      .filter(p => !p.spreads && NOT_OFFER_CARDS[p.file] === undefined)
      .map(p => p.at);
    expect(missing).toEqual([]);
  });

  it('every listed exception still projects pricing (the list stays true)', () => {
    const stale = Object.keys(NOT_OFFER_CARDS).filter(
      file => !projections.some(p => p.file === file && !p.spreads),
    );
    expect(stale).toEqual([]);
  });
});

describe('isPriceReduced', () => {
  it.each([
    [
      'below the day start',
      { pricing: { discountedPrice: 5 }, dynamicPricing: { startPrice: 6 } },
      true,
    ],
    [
      'at the day start',
      { pricing: { discountedPrice: 6 }, dynamicPricing: { startPrice: 6 } },
      false,
    ],
    // Unreachable by the sweep (the price never rises); a hand edit stops it instead.
    [
      'above the day start',
      { pricing: { discountedPrice: 7 }, dynamicPricing: { startPrice: 6 } },
      false,
    ],
    ['a fixed-price offer', { pricing: { discountedPrice: 5 } }, false],
    ['dynamic pricing null', { pricing: { discountedPrice: 5 }, dynamicPricing: null }, false],
    ['no start price projected', { pricing: { discountedPrice: 5 }, dynamicPricing: {} }, false],
    ['no pricing', { dynamicPricing: { startPrice: 6 } }, false],
    [
      'sold out',
      {
        status: OfferStatus.SOLD_OUT,
        pricing: { discountedPrice: 5 },
        dynamicPricing: { startPrice: 6 },
      },
      false,
    ],
    [
      'paused',
      {
        status: OfferStatus.PAUSED,
        pricing: { discountedPrice: 5 },
        dynamicPricing: { startPrice: 6 },
      },
      false,
    ],
    [
      'no status projected',
      { status: undefined, pricing: { discountedPrice: 5 }, dynamicPricing: { startPrice: 6 } },
      false,
    ],
    // The shop set this price by hand: dynamic pricing did not lower it.
    [
      'a price set by hand',
      { pricing: { discountedPrice: 5 }, dynamicPricing: { startPrice: 6, stoppedAt: new Date() } },
      false,
    ],
    // Whole millimes, as the notice's offer check compares (isBelowDayStart).
    [
      'float noise under the start',
      { pricing: { discountedPrice: 5.9999999999 }, dynamicPricing: { startPrice: 6 } },
      false,
    ],
  ])('%s', (_case, offer, expected) => {
    // On sale unless the row says otherwise.
    expect(isPriceReduced({ status: OfferStatus.ACTIVE, ...offer })).toBe(expected);
  });
});

describe('OfferPresenter.toCardDto priceReduced', () => {
  const lean = (extra: Record<string, unknown>) =>
    ({
      _id: 'offer-1',
      title: 'Bag',
      type: OfferType.SURPRISE_BAG,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 10,
      soldQuantity: 0,
      reservedQuantity: 0,
      availableFrom: new Date('2026-12-06T18:00:00Z'),
      availableUntil: new Date('2026-12-06T20:00:00Z'),
      status: OfferStatus.ACTIVE,
      establishmentId: { name: 'Shop' },
      ...extra,
    }) as never;

  it('says "Price reduced" once the sweep lowered the price', () => {
    const card = OfferPresenter.toCardDto(
      lean({
        pricing: { originalPrice: 20, discountedPrice: 7, discountPercentage: 65, currency: 'TND' },
        dynamicPricing: { startPrice: 8 },
      }),
    );
    expect(card.priceReduced).toBe(true);
    // The card keeps its two prices: no third one (owner, 2026-12-06).
    expect(card.pricing).toEqual({
      originalPrice: 20,
      discountedPrice: 7,
      discountPercentage: 65,
      currency: 'TND',
    });
  });

  it('is false at the day start and for a fixed-price offer', () => {
    expect(OfferPresenter.toCardDto(lean({ dynamicPricing: { startPrice: 8 } })).priceReduced).toBe(
      false,
    );
    expect(OfferPresenter.toCardDto(lean({})).priceReduced).toBe(false);
  });
});
