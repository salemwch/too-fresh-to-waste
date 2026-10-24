/**
 * The sentence a reader sees for a review, written from rating + highlight tags
 * in the viewer's language, with a legacy stored comment as the only fallback.
 *
 * Every locale is loaded, so a key missing from fr or ar renders as its raw
 * path and fails here rather than on a device.
 */

import { REVIEW_HIGHLIGHT_TAGS } from '@foodwaste/shared';
import i18next from 'i18next';

import ar from '../../../../i18n/locales/ar.json';
import en from '../../../../i18n/locales/en.json';
import fr from '../../../../i18n/locales/fr.json';
import {
  REVIEW_HIGHLIGHT_KEYS,
  REVIEW_TAG_HIGHLIGHTS,
  buildReviewComment,
  highlightsFromTags,
  isReviewHighlightKey,
  joinHighlights,
  reviewDisplayText,
  type ReviewTextSource,
} from '../reviewComment';

const tIn = (lng: string) => (key: string, options: Record<string, string | number>) =>
  i18next.t(key, { ...options, lng });

beforeAll(async () => {
  // The jest setup loads English only; add the other two so a key missing from
  // fr or ar renders as its raw path and fails the assertions below.
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
  await Promise.resolve();
});

const t = tIn('en');
const BUNDLES = { en, fr, ar } as const;

describe('buildReviewComment', () => {
  it('follows the rating when nothing is highlighted', () => {
    expect(buildReviewComment(5, [], t)).toBe(en.reviews.commentGreat);
    expect(buildReviewComment(4, [], t)).toBe(en.reviews.commentGreat);
    expect(buildReviewComment(3, [], t)).toBe(en.reviews.commentOkay);
    expect(buildReviewComment(2, [], t)).toBe(en.reviews.commentPoor);
    expect(buildReviewComment(1, [], t)).toBe(en.reviews.commentPoor);
  });

  it('does not call a one-star bag enjoyable because a highlight was ticked', () => {
    const comment = buildReviewComment(1, ['packaging'], t);
    expect(comment).not.toMatch(/enjoy/i);
    expect(comment).toContain(en.reviews.highlights.packaging);
  });

  it('lists every highlight in the order given', () => {
    const comment = buildReviewComment(5, ['foodQuality', 'valueForMoney', 'packaging'], t);
    expect(comment).toContain('Delicious food, Great value and Well packaged');
  });
});

describe('highlightsFromTags', () => {
  it('maps each chip tag to the highlight ReviewModal pairs it with', () => {
    expect(highlightsFromTags(['food', 'value', 'staff', 'packaged', 'pickup', 'eco'])).toEqual([
      'foodQuality',
      'valueForMoney',
      'serviceQuality',
      'packaging',
      'pickupExperience',
      'sustainability',
    ]);
  });

  it('covers every highlight exactly once', () => {
    expect([...Object.values(REVIEW_TAG_HIGHLIGHTS)].sort()).toEqual(
      [...REVIEW_HIGHLIGHT_KEYS].sort(),
    );
  });

  // The web (lib/review-text) and the backend (highlightsOf) accept exactly the
  // shared set; a tag only this app knows, or one it misses, reads differently
  // per client.
  it('knows exactly the shared highlight tags', () => {
    expect(Object.keys(REVIEW_TAG_HIGHLIGHTS).sort()).toEqual([...REVIEW_HIGHLIGHT_TAGS].sort());
  });

  it('ignores detailed-rating keys: they are not tags', () => {
    expect(highlightsFromTags([...REVIEW_HIGHLIGHT_KEYS])).toEqual([]);
  });

  it('ignores unknown and inherited names, and repeats', () => {
    expect(highlightsFromTags(['bogus', 'toString', 'eco', 'eco', 'food'])).toEqual([
      'sustainability',
      'foodQuality',
    ]);
  });

  it('returns nothing for absent tags', () => {
    expect(highlightsFromTags(undefined)).toEqual([]);
    expect(highlightsFromTags(null)).toEqual([]);
    expect(highlightsFromTags([])).toEqual([]);
  });
});

describe('reviewDisplayText', () => {
  type Case = [label: string, review: ReviewTextSource, expected: (b: typeof en) => string];

  const LEGACY = 'Le pain était encore chaud, merci !';

  const cases: Case[] = [
    [
      'tags present: written from rating + tags',
      { overallRating: 5, tags: ['food', 'value'] },
      b =>
        b.reviews.commentGreatWith.replace(
          '{{highlights}}',
          b.reviews.listAnd
            .replace('{{head}}', b.reviews.highlights.foodQuality)
            .replace('{{last}}', b.reviews.highlights.valueForMoney),
        ),
    ],
    [
      'no tags, no comment: the plain sentence for the rating',
      { overallRating: 3, tags: [] },
      b => b.reviews.commentOkay,
    ],
    [
      'no tags, blank comment: still the plain sentence',
      { overallRating: 1, comment: '   ' },
      b => b.reviews.commentPoor,
    ],
    [
      'legacy comment without tags: the stored comment, as written',
      { overallRating: 2, tags: [], comment: LEGACY },
      () => LEGACY,
    ],
    [
      'only unknown tags plus a stored comment: the stored comment',
      { overallRating: 4, tags: ['bogus'], comment: LEGACY },
      () => LEGACY,
    ],
    [
      'an unknown tag is ignored, known ones still render',
      { overallRating: 3, tags: ['bogus', 'eco'] },
      b => b.reviews.commentOkayWith.replace('{{highlights}}', b.reviews.highlights.sustainability),
    ],
    [
      'tags plus an app-composed comment: the viewer-language sentence, not the comment',
      {
        overallRating: 4,
        tags: ['staff'],
        comment: 'Friendly staff! Really enjoyed this surprise bag.',
      },
      b =>
        b.reviews.commentGreatWith.replace('{{highlights}}', b.reviews.highlights.serviceQuality),
    ],
  ];

  describe.each(['en', 'fr', 'ar'] as const)('%s', lng => {
    const tl = tIn(lng);
    const bundle = BUNDLES[lng] as typeof en;

    it.each(cases)('%s', (_label, review, expected) => {
      const text = reviewDisplayText(review, tl);
      expect(text).toBe(expected(bundle));
      // A raw key path means the translation is missing in this locale.
      expect(text).not.toMatch(/reviews\./);
    });
  });

  it.each([
    [5, 'commentGreat'],
    [4, 'commentGreat'],
    [3.5, 'commentOkay'],
    [3, 'commentOkay'],
    [2.9, 'commentPoor'],
    [2, 'commentPoor'],
    [1, 'commentPoor'],
  ] as const)('rating %d takes the %s tone', (rating, key) => {
    expect(reviewDisplayText({ overallRating: rating }, t)).toBe(en.reviews[key]);
  });

  it('writes Arabic with the Arabic list separators', () => {
    const text = reviewDisplayText({ overallRating: 5, tags: ['food', 'value', 'eco'] }, tIn('ar'));
    expect(text).toContain(
      `${ar.reviews.highlights.foodQuality}، ${ar.reviews.highlights.valueForMoney} و${ar.reviews.highlights.sustainability}`,
    );
  });
});

describe('joinHighlights', () => {
  it('returns an empty string for no labels', () => {
    expect(joinHighlights([], t)).toBe('');
  });

  it('returns a single label unchanged', () => {
    expect(joinHighlights(['A'], t)).toBe('A');
  });

  it('joins two with the locale conjunction only', () => {
    expect(joinHighlights(['A', 'B'], t)).toBe('A and B');
    expect(joinHighlights(['A', 'B'], tIn('fr'))).toBe('A et B');
  });
});

describe('isReviewHighlightKey', () => {
  it('accepts every chip key and rejects anything else', () => {
    for (const key of REVIEW_HIGHLIGHT_KEYS) expect(isReviewHighlightKey(key)).toBe(true);
    expect(isReviewHighlightKey('overall')).toBe(false);
    expect(isReviewHighlightKey('toString')).toBe(false);
  });
});
