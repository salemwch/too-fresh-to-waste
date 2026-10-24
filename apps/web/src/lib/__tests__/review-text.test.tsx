import { REVIEW_HIGHLIGHT_TAGS } from '@foodwaste/shared';
import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { useReviewText } from '@/hooks/use-review-text';
import {
  describeReviewText,
  highlightCounts,
  reviewTagsOf,
  reviewTone,
  toReviewTag,
  type ReviewTextSource,
} from '../review-text';

/**
 * The sentence a reader sees for a review: written from rating + highlight tags
 * in the viewer's language, with a legacy stored comment as the only fallback.
 * Same rule and same templates as the mobile `reviewDisplayText`
 * (apps/mobile/src/features/offers/utils/__tests__/reviewComment.test.ts).
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function formatterIn(locale: Locale) {
  const { result } = renderHook(() => useReviewText(), {
    wrapper: ({ children }) => (
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {children}
      </NextIntlClientProvider>
    ),
  });
  return result.current;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? `{${key}}`);

describe('describeReviewText', () => {
  const LEGACY = 'Le pain était encore chaud, merci !';

  it.each<[string, ReviewTextSource, ReturnType<typeof describeReviewText>]>([
    [
      'tags present: written from rating + tags',
      { overallRating: 5, tags: ['food', 'value'] },
      { kind: 'written', tone: 'great', highlights: ['food', 'value'] },
    ],
    [
      'no tags, no comment: the plain sentence for the rating',
      { overallRating: 3, tags: [] },
      { kind: 'written', tone: 'okay', highlights: [] },
    ],
    [
      'no tags, blank comment: still the plain sentence',
      { overallRating: 1, comment: '  ' },
      { kind: 'written', tone: 'poor', highlights: [] },
    ],
    [
      'legacy comment without tags: the stored comment',
      { overallRating: 2, tags: [], comment: LEGACY },
      { kind: 'stored', text: LEGACY },
    ],
    [
      'only unknown tags plus a stored comment: the stored comment',
      { overallRating: 4, tags: ['bogus'], comment: LEGACY },
      { kind: 'stored', text: LEGACY },
    ],
    [
      'an unknown tag is ignored, known ones still render',
      { overallRating: 3, tags: ['bogus', 'eco'] },
      { kind: 'written', tone: 'okay', highlights: ['eco'] },
    ],
    [
      'tags plus an app-composed comment: written, the comment ignored',
      { overallRating: 4, tags: ['staff'], comment: 'Friendly staff! Really enjoyed it.' },
      { kind: 'written', tone: 'great', highlights: ['staff'] },
    ],
  ])('%s', (_label, review, expected) => {
    expect(describeReviewText(review)).toEqual(expected);
  });

  it.each([
    [5, 'great'],
    [4, 'great'],
    [3.5, 'okay'],
    [3, 'okay'],
    [2.9, 'poor'],
    [2, 'poor'],
    [1, 'poor'],
  ] as const)('rating %d is %s', (rating, tone) => {
    expect(reviewTone(rating)).toBe(tone);
  });
});

/**
 * The highlights are a closed set, the same in every reader: the backend
 * (`highlightsOf`, the trending aggregation) and the mobile app
 * (`highlightsFromTags`) accept exactly these six tags and ignore anything
 * else. A detailed-rating key (`foodQuality`) is not a tag: accepting it here
 * alone made the same stored review read differently on the web.
 */
describe('toReviewTag / reviewTagsOf', () => {
  const TAGS = ['food', 'value', 'staff', 'packaged', 'pickup', 'eco'];

  it('the closed set is the shared one, written out by hand', () => {
    expect([...REVIEW_HIGHLIGHT_TAGS]).toEqual(TAGS);
  });

  it('accepts exactly the six tags', () => {
    expect(TAGS.map(toReviewTag)).toEqual(TAGS);
  });

  it.each([
    'foodQuality',
    'valueForMoney',
    'serviceQuality',
    'packaging',
    'pickupExperience',
    'sustainability',
  ])('ignores the detailed-rating key %s, as the backend and the app do', key => {
    expect(toReviewTag(key)).toBeNull();
    expect(reviewTagsOf([key])).toEqual([]);
  });

  it('a review tagged only with detailed-rating keys reads as its stored comment, as elsewhere', () => {
    expect(
      describeReviewText({ overallRating: 5, tags: ['foodQuality'], comment: 'Bon pain' }),
    ).toEqual({ kind: 'stored', text: 'Bon pain' });
  });

  it('rejects free text and inherited names', () => {
    expect(toReviewTag('delicious')).toBeNull();
    expect(toReviewTag('toString')).toBeNull();
    expect(toReviewTag('')).toBeNull();
  });

  it('keeps order, drops repeats and unknowns, tolerates absent tags', () => {
    expect(reviewTagsOf(['eco', 'bogus', 'sustainability', 'food', 'eco'])).toEqual([
      'eco',
      'food',
    ]);
    expect(reviewTagsOf(undefined)).toEqual([]);
    expect(reviewTagsOf(null)).toEqual([]);
  });
});

describe('highlightCounts', () => {
  it('keeps known highlights in rank order and drops raw keywords and detailed keys', () => {
    expect(
      highlightCounts([
        { keyword: 'delicious', count: 9 },
        { keyword: 'foodQuality', count: 7 },
        { keyword: 'eco', count: 4 },
        { keyword: 'food', count: 2 },
        { keyword: 'eco', count: 1 },
      ]),
    ).toEqual([
      { tag: 'eco', count: 4 },
      { tag: 'food', count: 2 },
    ]);
  });

  it('is empty for no keywords', () => {
    expect(highlightCounts([])).toEqual([]);
  });
});

describe.each(['en', 'fr', 'ar'] as const)('useReviewText (%s)', locale => {
  const m = MESSAGES[locale].dashboard.reviewText;

  it('writes the plain sentence for each tone', () => {
    const f = formatterIn(locale);
    expect(f.text({ overallRating: 5 })).toBe(m.commentGreat);
    expect(f.text({ overallRating: 3 })).toBe(m.commentOkay);
    expect(f.text({ overallRating: 1 })).toBe(m.commentPoor);
  });

  it('lists one, two and three highlights with the locale separators', () => {
    const f = formatterIn(locale);
    expect(f.text({ overallRating: 4, tags: ['food'] })).toBe(
      fill(m.commentGreatWith, { highlights: m.highlights.food }),
    );
    expect(f.text({ overallRating: 3, tags: ['value', 'eco'] })).toBe(
      fill(m.commentOkayWith, {
        highlights: fill(m.listAnd, { head: m.highlights.value, last: m.highlights.eco }),
      }),
    );
    expect(f.text({ overallRating: 1, tags: ['staff', 'packaged', 'pickup'] })).toBe(
      fill(m.commentPoorWith, {
        highlights: fill(m.listAnd, {
          head: `${m.highlights.staff}${m.listSeparator}${m.highlights.packaged}`,
          last: m.highlights.pickup,
        }),
      }),
    );
  });

  it('shows a legacy comment as written, in any locale', () => {
    const f = formatterIn(locale);
    expect(f.text({ overallRating: 2, comment: 'Original words' })).toBe('Original words');
  });

  it('labels every highlight', () => {
    const f = formatterIn(locale);
    for (const tag of ['food', 'value', 'staff', 'packaged', 'pickup', 'eco'] as const) {
      expect(f.highlightLabel(tag)).toBe(m.highlights[tag]);
    }
  });
});

describe('parity with the mobile templates', () => {
  it('en sentences match the mobile strings word for word', () => {
    const f = formatterIn('en');
    expect(f.text({ overallRating: 5, tags: ['food', 'value', 'packaged'] })).toBe(
      'Delicious food, Great value and Well packaged! Really enjoyed this surprise bag.',
    );
  });

  it('ar joins with the Arabic comma and conjunction', () => {
    const f = formatterIn('ar');
    expect(f.text({ overallRating: 5, tags: ['food', 'value', 'eco'] })).toContain(
      'طعام لذيذ، قيمة ممتازة وصديق للبيئة',
    );
  });
});
