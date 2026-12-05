/**
 * Account and establishment notices in the recipient's language.
 *
 * English is pinned to the exact wording these notices had before they were
 * localised: account status and approval copy must not change meaning by
 * accident. French and Arabic must carry the same facts (the name, the reason
 * an admin gave, the date).
 */
import * as fs from 'fs';

import { AR } from '../../../common/errors/catalog/ar';
import type { ReviewHighlight } from '../../../reviews/utils/review-highlights';
import { repoPath } from '../../../../test/helpers/repo-path';
import {
  dailyBagAutoNoticeCopy,
  dailyBagPromptCopy,
  establishmentApprovedCopy,
  establishmentRejectedCopy,
  establishmentStatusCopy,
  formatNoticeDate,
  merchantNewOrderCopy,
  newReviewCopy,
  reviewSentence,
  noticeLocale,
  seasonQualifyReminderCopy,
  seasonWinnerCopy,
  noticeWrapperCopy,
  trialExpiredCopy,
  storeStoppedDriverOrderCancelledCopy,
  storeStoppedOrderCancelledCopy,
  subscriptionExpiredCopy,
  trialExpiringSoonCopy,
  trialExtendedCopy,
  userStatusCopy,
  userStatusCriticalCopy,
} from '../notification-copy';

const LOCALES = ['en', 'fr', 'ar'] as const;
const NAME = 'Boulangerie Lac';
const REASON = 'Hygiene inspection';
// 23:30 UTC is already the next day in Tunis (UTC+1).
const LATE_EVENING = new Date('2026-12-14T23:30:00Z');

describe('notice copy: English is unchanged', () => {
  it('establishment approved', () => {
    expect(
      establishmentApprovedCopy('en', { name: NAME, trialDays: 60, trialEndsAt: LATE_EVENING }),
    ).toEqual({
      title: `🎉 Your establishment "${NAME}" has been approved!`,
      body: 'Congratulations! Your establishment is approved and you can now create offers. Your 60-day free trial runs until 15 December 2026. After that, subscribe to a plan to continue.',
    });
  });

  it('establishment rejected, with and without a reason', () => {
    expect(establishmentRejectedCopy('en', { name: NAME, reason: REASON }).body).toBe(
      `We regret to inform you that your establishment application was not approved. Reason: ${REASON}`,
    );
    expect(establishmentRejectedCopy('en', { name: NAME, reason: undefined }).body).toBe(
      'We regret to inform you that your establishment application was not approved. Reason: Not specified',
    );
  });

  it.each([
    [
      'active',
      undefined,
      `✅ Your establishment "${NAME}" is now active`,
      'Great news! Your establishment has been reactivated and is now live on our platform.',
    ],
    [
      'suspended',
      REASON,
      `⚠️ Your establishment "${NAME}" has been suspended`,
      `Your establishment has been temporarily suspended. Reason: ${REASON} Please contact support if you have any questions.`,
    ],
    [
      'suspended',
      undefined,
      `⚠️ Your establishment "${NAME}" has been suspended`,
      'Your establishment has been temporarily suspended. ',
    ],
    [
      'rejected',
      REASON,
      `❌ Your establishment "${NAME}" has been rejected`,
      `Your establishment status has been changed to rejected. Reason: ${REASON} Please contact support if you have any questions.`,
    ],
    [
      'pending',
      undefined,
      `📢 Status update for "${NAME}"`,
      'Your establishment status has been updated to pending.',
    ],
  ])('establishment status %s (reason: %s)', (status, reason, title, body) => {
    expect(establishmentStatusCopy('en', { name: NAME, status, reason })).toEqual({ title, body });
  });

  it('trial expiring soon and expired', () => {
    expect(
      trialExpiringSoonCopy('en', { name: NAME, daysRemaining: 2, trialEndsAt: LATE_EVENING }),
    ).toEqual({
      title: '⏰ Your free trial ends in 2 days',
      body: `Your free trial for "${NAME}" ends on 15 December 2026. Subscribe to a plan to continue using the platform without interruption.`,
    });
    expect(
      trialExpiringSoonCopy('en', { name: NAME, daysRemaining: 1, trialEndsAt: LATE_EVENING })
        .title,
    ).toBe('⏰ Your free trial ends in 1 day');
    expect(trialExpiredCopy('en', { name: NAME, openOrdersCancelled: true }).title).toBe(
      `🛑 Your free trial for "${NAME}" has ended`,
    );
  });

  it('trial extended: the new end on the Tunis day the trial banner prints', () => {
    expect(trialExtendedCopy('en', { name: NAME, trialEndsAt: LATE_EVENING })).toEqual({
      title: `📅 Your free trial for "${NAME}" has been extended`,
      body: `Good news: your free trial for "${NAME}" has been extended and now ends on 15 December 2026. Subscribe to a plan before then to keep using the platform without interruption.`,
    });
  });

  it.each([
    [
      'active',
      'Account Activated',
      'Your account has been activated and you can now access all platform features.',
    ],
    [
      'suspended',
      'Account Suspended',
      'Your account has been temporarily suspended. Please contact support for more information.',
    ],
    [
      'blocked',
      'Account Blocked',
      'Your account has been blocked. Please contact support for assistance.',
    ],
    [
      'pending',
      'Account Under Review',
      'Your account status has been changed to pending review. We will notify you once the review is complete.',
    ],
  ] as const)('account %s, no reason', (status, title, body) => {
    expect(userStatusCopy('en', { status, reason: undefined })).toEqual({ title, body });
  });

  it('account suspended with a reason, and the critical push', () => {
    expect(userStatusCopy('en', { status: 'suspended', reason: REASON }).body).toBe(
      `Your account has been temporarily suspended. Reason: ${REASON}.`,
    );
    expect(userStatusCriticalCopy('en', { status: 'blocked', reason: undefined })).toEqual({
      title: 'Important Account Update',
      body: 'Your account has been blocked. Check your email for details.',
    });
  });
});

describe('notice copy in French and Arabic', () => {
  it.each(['fr', 'ar'] as const)('%s carries the name and the reason the admin gave', locale => {
    const status = establishmentStatusCopy(locale, {
      name: NAME,
      status: 'suspended',
      reason: REASON,
    });
    const rejected = establishmentRejectedCopy(locale, { name: NAME, reason: REASON });
    const account = userStatusCopy(locale, { status: 'blocked', reason: REASON });

    expect(status.title).toContain(NAME);
    expect(status.body).toContain(REASON);
    expect(rejected.body).toContain(REASON);
    expect(account.body).toContain(REASON);
    expect(status.body).not.toContain('Reason:');
  });

  it.each(['fr', 'ar'] as const)('%s has every notice, none empty or English', locale => {
    const all = [
      establishmentApprovedCopy(locale, { name: NAME, trialDays: 60, trialEndsAt: LATE_EVENING }),
      establishmentRejectedCopy(locale, { name: NAME, reason: undefined }),
      ...['active', 'suspended', 'rejected', 'pending', 'inactive'].map(status =>
        establishmentStatusCopy(locale, { name: NAME, status, reason: undefined }),
      ),
      trialExpiringSoonCopy(locale, { name: NAME, daysRemaining: 2, trialEndsAt: LATE_EVENING }),
      trialExtendedCopy(locale, { name: NAME, trialEndsAt: LATE_EVENING }),
      ...[true, false].flatMap(openOrdersCancelled => [
        trialExpiredCopy(locale, { name: NAME, openOrdersCancelled }),
        subscriptionExpiredCopy(locale, { name: NAME, openOrdersCancelled }),
      ]),
      storeStoppedDriverOrderCancelledCopy(locale, { storeName: NAME, orderNumber: 'ORD-1' }),
      storeStoppedOrderCancelledCopy(locale, {
        storeName: NAME,
        orderNumber: 'ORD-1',
        refunded: true,
      }),
      storeStoppedOrderCancelledCopy(locale, {
        storeName: NAME,
        orderNumber: 'ORD-1',
        refunded: false,
      }),
      ...(['active', 'suspended', 'blocked', 'pending'] as const).map(status =>
        userStatusCopy(locale, { status, reason: undefined }),
      ),
      userStatusCriticalCopy(locale, { status: 'suspended', reason: undefined }),
    ];

    for (const { title, body } of all) {
      expect(title.trim()).not.toBe('');
      expect(body.trim()).not.toBe('');
      expect(`${title} ${body}`).not.toMatch(/\b(Your|account|establishment|trial)\b/);
    }
  });

  it.each([
    [1, 'يوم واحد'],
    [2, 'يومين'],
    [5, '5 أيام'],
    [14, '14 يومًا'],
  ])('writes %i days the Arabic way', (days, expected) => {
    expect(
      trialExpiringSoonCopy('ar', { name: NAME, daysRemaining: days, trialEndsAt: LATE_EVENING })
        .title,
    ).toContain(expected);
  });

  it('dates the notice in Tunis time, in each language', () => {
    expect(formatNoticeDate(LATE_EVENING, 'en')).toBe('15 December 2026');
    expect(formatNoticeDate(LATE_EVENING, 'fr')).toBe('15 décembre 2026');
    expect(formatNoticeDate(LATE_EVENING, 'ar')).toMatch(/15/);
  });

  it.each(LOCALES)('%s translates the email wrapper', locale => {
    const copy = noticeWrapperCopy(locale);

    expect(copy.viewDetails.trim()).not.toBe('');
    expect(copy.rights).toContain('Too Fresh To Waste');
  });
});

describe('noticeLocale', () => {
  it.each([
    ['fr', 'fr'],
    ['ar', 'ar'],
    ['en', 'en'],
    ['de', 'en'],
    [undefined, 'en'],
    ['', 'en'],
  ])('maps %p to %s', (stored, expected) => {
    expect(noticeLocale(stored)).toBe(expected);
  });
});

describe('notice copy with incomplete input', () => {
  it.each(LOCALES)('%s: a blank or whitespace reason reads as no reason', locale => {
    for (const reason of ['', '   ']) {
      const rejected = establishmentRejectedCopy(locale, { name: NAME, reason });
      const status = establishmentStatusCopy(locale, { name: NAME, status: 'suspended', reason });
      const statusWithout = establishmentStatusCopy(locale, {
        name: NAME,
        status: 'suspended',
        reason: undefined,
      });

      expect(rejected).toEqual(
        establishmentRejectedCopy(locale, { name: NAME, reason: undefined }),
      );
      expect(status).toEqual(statusWithout);
    }
  });

  it('keeps a real reason, trimmed', () => {
    expect(establishmentRejectedCopy('en', { name: NAME, reason: `  ${REASON}  ` }).body).toBe(
      `We regret to inform you that your establishment application was not approved. Reason: ${REASON}`,
    );
  });

  it.each(LOCALES)(
    '%s: a missing or invalid trial date never prints a gap or "Invalid Date"',
    locale => {
      for (const trialEndsAt of [undefined, new Date('not a date')]) {
        const approved = establishmentApprovedCopy(locale, {
          name: NAME,
          trialDays: 60,
          trialEndsAt,
        });
        expect(approved.body).not.toMatch(/Invalid Date| \.|\.\./);
        expect(approved.body).toContain('60');
      }
      const soon = trialExpiringSoonCopy(locale, {
        name: NAME,
        daysRemaining: 2,
        trialEndsAt: new Date('not a date'),
      });
      expect(soon.body).not.toMatch(/Invalid Date| \./);
      const extended = trialExtendedCopy(locale, {
        name: NAME,
        trialEndsAt: new Date('not a date'),
      });
      expect(extended.body).not.toMatch(/Invalid Date| \.|undefined/);
      expect(extended.body).toContain(NAME);
    },
  );

  it.each([
    ['fr', 'et se termine désormais le 15 décembre 2026'],
    ['ar', 'وتنتهي الآن في 15 ديسمبر 2026'],
  ] as const)('%s: the extension names the new end and the shop', (locale, end) => {
    const copy = trialExtendedCopy(locale, { name: NAME, trialEndsAt: LATE_EVENING });

    expect(copy.title).toContain(NAME);
    expect(copy.body).toContain(NAME);
    expect(copy.body).toContain(end);
  });
});

describe('new review notice', () => {
  it.each(LOCALES)('%s: names the shop and the rating, and quotes the review sentence', locale => {
    const copy = newReviewCopy(locale, { name: NAME, rating: 4, highlights: ['food'] });
    expect(copy.title).toContain(NAME);
    expect(copy.title).toContain('4/5');
    expect(copy.body).toContain(reviewSentence(locale, 4, ['food']));
  });

  it('English wording', () => {
    expect(newReviewCopy('en', { name: NAME, rating: 2, highlights: ['staff'] })).toEqual({
      title: 'New 2/5 review for "Boulangerie Lac"',
      body: 'A customer reviewed Boulangerie Lac. See it on the Reviews page of your dashboard. Their review: "Liked: Friendly staff, but the bag did not meet my expectations."',
    });
  });

  describe('reviewSentence', () => {
    it.each([
      [5, 'Great experience! Really enjoyed this surprise bag.'],
      [4, 'Great experience! Really enjoyed this surprise bag.'],
      [3, 'Decent experience. The bag was okay overall.'],
      [2, 'Disappointing experience. The bag did not meet my expectations.'],
      [1, 'Disappointing experience. The bag did not meet my expectations.'],
    ])('%i stars, no highlight: the plain sentence for its tone', (rating, sentence) => {
      expect(reviewSentence('en', rating, [])).toBe(sentence);
    });

    it('lists one, two and three highlights in the order picked', () => {
      expect(reviewSentence('en', 5, ['eco'])).toBe(
        'Eco-friendly! Really enjoyed this surprise bag.',
      );
      expect(reviewSentence('fr', 3, ['value', 'food'])).toBe(
        'J’ai aimé : Bon rapport qualité-prix et Nourriture délicieuse. Le panier était correct dans l’ensemble.',
      );
      expect(reviewSentence('ar', 1, ['food', 'staff', 'pickup'])).toBe(
        'أعجبني: طعام لذيذ، فريق ودود واستلام سريع، لكن السلة لم تكن في مستوى توقعاتي.',
      );
    });

    it('never says it enjoyed the bag on a low rating with highlights', () => {
      expect(reviewSentence('en', 1, ['food'])).not.toContain('Really enjoyed');
    });
  });

  /**
   * The email quotes the sentence the apps show. Mobile and web keep it in
   * their own locale files; this reads them and compares every tone and
   * highlight in every locale, so a wording change in one place fails here.
   */
  describe('says what the apps say', () => {
    // From the workspace root, so it also reads from Stryker's copy of the backend.
    const read = (file: string): Record<string, unknown> =>
      JSON.parse(fs.readFileSync(repoPath('apps', file), 'utf8')) as Record<string, unknown>;
    const MOBILE_KEY: Record<ReviewHighlight, string> = {
      food: 'foodQuality',
      value: 'valueForMoney',
      staff: 'serviceQuality',
      packaged: 'packaging',
      pickup: 'pickupExperience',
      eco: 'sustainability',
    };

    interface SentenceSource {
      plain: (tone: string) => string;
      withH: (tone: string, h: string) => string;
      label: (h: ReviewHighlight) => string;
      join: (labels: string[]) => string;
    }

    const fromCopy = (
      c: Record<string, unknown>,
      placeholder: (n: string) => string,
      labelKey: (h: ReviewHighlight) => string,
    ): SentenceSource => {
      const s = (k: string): string => String(c[k]);
      const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
      return {
        plain: tone => s(`comment${cap(tone)}`),
        withH: (tone, h) => s(`comment${cap(tone)}With`).replace(placeholder('highlights'), h),
        label: h => String((c['highlights'] as Record<string, unknown>)[labelKey(h)]),
        join: labels =>
          labels.length <= 1
            ? (labels[0] ?? '')
            : s('listAnd')
                .replace(placeholder('head'), labels.slice(0, -1).join(s('listSeparator')))
                .replace(placeholder('last'), labels[labels.length - 1] ?? ''),
      };
    };

    const sources: Array<[string, (locale: string) => SentenceSource]> = [
      [
        'mobile',
        locale =>
          fromCopy(
            read(`mobile/src/i18n/locales/${locale}.json`)['reviews'] as Record<string, unknown>,
            n => `{{${n}}}`,
            h => MOBILE_KEY[h],
          ),
      ],
      [
        'web',
        locale =>
          fromCopy(
            (read(`web/src/messages/${locale}.json`)['dashboard'] as Record<string, unknown>)[
              'reviewText'
            ] as Record<string, unknown>,
            n => `{${n}}`,
            h => h,
          ),
      ],
    ];
    const RATINGS = [
      [5, 'great'],
      [3, 'okay'],
      [1, 'poor'],
    ] as const;
    const PICKS: ReviewHighlight[][] = [
      [],
      ['food'],
      ['value', 'eco'],
      ['staff', 'packaged', 'pickup'],
      ['food', 'value', 'staff', 'packaged', 'pickup', 'eco'],
    ];

    describe.each(sources)('%s', (_app, sourceFor) => {
      it.each(LOCALES)('%s: every tone, every highlight', locale => {
        const app = sourceFor(locale);
        for (const [rating, tone] of RATINGS) {
          for (const picks of PICKS) {
            const expected =
              picks.length === 0
                ? app.plain(tone)
                : app.withH(tone, app.join(picks.map(h => app.label(h))));
            expect(reviewSentence(locale, rating, picks)).toBe(expected);
          }
        }
      });
    });
  });
});

describe('season winner push', () => {
  const PRIZE = 'Electric Scooter';

  it('English keeps the wording the push shipped with', () => {
    expect(seasonWinnerCopy('en', { rank: 2, prizeName: PRIZE })).toEqual({
      title: '🎉 You won a prize!',
      body: `You finished #2 on the leaderboard and won the ${PRIZE}. Claim your prize now!`,
    });
  });

  it.each(['fr', 'ar'] as const)('%s carries the rank and the prize, in that language', locale => {
    const { title, body } = seasonWinnerCopy(locale, { rank: 3, prizeName: PRIZE });

    expect(body).toContain('3');
    expect(body).toContain(PRIZE);
    expect(`${title} ${body}`).not.toMatch(/\b(You|won|leaderboard|Claim)\b/);
  });

  it.each(LOCALES)('%s: no prize name, or a blank one, names the grand prize', locale => {
    const unnamed = seasonWinnerCopy(locale, { rank: 1, prizeName: undefined });

    expect(seasonWinnerCopy(locale, { rank: 1, prizeName: '   ' })).toEqual(unnamed);
    expect(unnamed.body).toContain('1');
    expect(unnamed.body).not.toMatch(/undefined|:\s*\./);
    expect(unnamed.title.trim()).not.toBe('');
  });

  it('pins the unnamed English body', () => {
    expect(seasonWinnerCopy('en', { rank: 1, prizeName: undefined }).body).toBe(
      'You finished #1 on the leaderboard and won the grand prize. Claim it now!',
    );
  });
});

describe('season qualify reminder push', () => {
  it('English pins the plural and the singular', () => {
    expect(seasonQualifyReminderCopy('en', { rank: 2, bagsToQualify: 3 })).toEqual({
      title: 'Lock in your grand prize spot',
      body: "You're #2. Save 3 more bags before the season ends to qualify for the grand prize.",
    });
    expect(seasonQualifyReminderCopy('en', { rank: 1, bagsToQualify: 1 }).body).toBe(
      "You're #1. Save 1 more bag before the season ends to qualify for the grand prize.",
    );
  });

  it.each(['fr', 'ar'] as const)('%s carries the rank and the bags, in that language', locale => {
    const { title, body } = seasonQualifyReminderCopy(locale, { rank: 4, bagsToQualify: 7 });

    expect(body).toContain('4');
    expect(body).toContain('7');
    expect(title.trim()).not.toBe('');
    expect(`${title} ${body}`).not.toMatch(/\b(You|Save|bags?|season|grand prize)\b/);
  });

  it('pins the French body', () => {
    expect(seasonQualifyReminderCopy('fr', { rank: 4, bagsToQualify: 7 }).body).toBe(
      'Vous êtes n° 4. Sacs à sauver encore avant la fin de la saison pour vous qualifier : 7.',
    );
  });
});

describe("today's Surprise Bag alerts", () => {
  const BAG = { name: 'Panier du soir', quantity: 8, saleTime: '18:30' };

  it('English pins the prompt and the notice, plural and singular', () => {
    expect(dailyBagPromptCopy('en', BAG)).toEqual({
      title: 'Publish your Surprise Bags?',
      body: 'Panier du soir: 8 bags planned for 18:30. Open your dashboard and tap Publish to put them on sale.',
    });
    expect(dailyBagPromptCopy('en', { ...BAG, quantity: 1 }).body).toBe(
      'Panier du soir: 1 bag planned for 18:30. Open your dashboard and tap Publish to put them on sale.',
    );
    expect(dailyBagAutoNoticeCopy('en', BAG)).toEqual({
      title: 'Your Surprise Bags go on sale soon',
      body: 'Panier du soir: 8 bags go on sale automatically at 18:30. Change or pause them before then.',
    });
    expect(dailyBagAutoNoticeCopy('en', { ...BAG, quantity: 1 }).body).toBe(
      'Panier du soir: 1 bag goes on sale automatically at 18:30. Change or pause them before then.',
    );
  });

  it.each([
    ['fr', 'prompt', dailyBagPromptCopy],
    ['ar', 'prompt', dailyBagPromptCopy],
    ['fr', 'notice', dailyBagAutoNoticeCopy],
    ['ar', 'notice', dailyBagAutoNoticeCopy],
  ] as const)(
    '%s %s carries the bag, its number and its time, in that language',
    (locale, _kind, copy) => {
      const { title, body } = copy(locale, { ...BAG, quantity: 7 });

      expect(body).toContain('Panier du soir');
      expect(body).toContain(': 7.');
      expect(body).toContain('18:30');
      expect(title.trim()).not.toBe('');
      expect(`${title} ${body}`).not.toMatch(/(Publish your|bags?|on sale|Change or pause)/);
    },
  );

  it('pins the French and Arabic notice', () => {
    expect(dailyBagAutoNoticeCopy('fr', BAG)).toEqual({
      title: 'Vos paniers surprise sont bientôt en vente',
      body: 'Panier du soir : paniers mis en vente automatiquement à 18:30 : 8. Modifiez-les ou mettez-les en pause avant.',
    });
    expect(dailyBagAutoNoticeCopy('ar', BAG).body).toBe(
      'Panier du soir: عدد الأكياس التي ستُعرض للبيع تلقائيًا على الساعة 18:30: 8. عدّلها أو أوقفها مؤقتًا قبل ذلك.',
    );
    expect(dailyBagPromptCopy('ar', BAG).body).toBe(
      'Panier du soir: عدد الأكياس المخطط لها على الساعة 18:30: 8. افتح لوحة التحكم واضغط «انشر» لعرضها للبيع.',
    );
  });

  it('the Arabic names the bags as the dashboard does (أكياس) and its button «انشر»', () => {
    const words = [
      dailyBagPromptCopy('ar', BAG),
      dailyBagAutoNoticeCopy('ar', BAG),
      { title: '', body: AR.DAILY_BAG_PUBLISH_FAILED },
      { title: '', body: AR.DAILY_BAG_OWNER_INACTIVE },
    ].map(({ title, body }) => `${title} ${body}`);

    for (const text of words) {
      expect(text).toContain('أكياس');
      expect(text).not.toMatch(/سلال|«نشر»/);
    }
    for (const text of [words[0], words[2], words[3]]) {
      expect(text).toContain('«انشر»');
    }
  });

  /** Every Arabic error the Surprise Bag days and their offers can answer with. */
  const DAILY_BAG_CODES = (Object.keys(AR) as Array<keyof typeof AR>).filter(code =>
    /^(DAILY_BAGS?_|OFFER_(FROM|RESTORE)_DAILY_BAG$)/.test(code),
  );

  it('finds the daily-bag codes it checks', () => {
    expect(DAILY_BAG_CODES).toEqual(
      expect.arrayContaining([
        'DAILY_BAGS_UNAVAILABLE',
        'DAILY_BAG_CANCELLED',
        'DAILY_BAG_ALREADY_PUBLISHED',
        'OFFER_FROM_DAILY_BAG',
        'OFFER_RESTORE_DAILY_BAG',
      ]),
    );
  });

  it.each([
    ...DAILY_BAG_CODES.map(code => [`the catalog's ${code}`, AR[code]] as const),
    ...(['title', 'body'] as const).flatMap(part => [
      [`the prompt's ${part}`, dailyBagPromptCopy('ar', BAG)[part]] as const,
      [`the notice's ${part}`, dailyBagAutoNoticeCopy('ar', BAG)[part]] as const,
    ]),
  ])('%s says كيس / أكياس, never سلة / سلال', (_where, text) => {
    expect(text).not.toMatch(/سلة|سلال/);
  });
});

describe('order cancelled because the store stopped trading', () => {
  it('English names the shop and the order, and says what happens to the money', () => {
    expect(
      storeStoppedOrderCancelledCopy('en', {
        storeName: NAME,
        orderNumber: 'ORD-12345678',
        refunded: false,
      }),
    ).toEqual({
      title: 'Your order was cancelled',
      body: `"${NAME}" is no longer taking orders, so your order ORD-12345678 was cancelled. You have nothing to pay.`,
    });
    expect(
      storeStoppedOrderCancelledCopy('en', {
        storeName: NAME,
        orderNumber: 'ORD-12345678',
        refunded: true,
      }).body,
    ).toMatch(/Your payment will be refunded\.$/);
  });

  it.each(['fr', 'ar'] as const)(
    '%s carries the shop, the order number and a different line per refund',
    locale => {
      const paid = storeStoppedOrderCancelledCopy(locale, {
        storeName: NAME,
        orderNumber: 'ORD-9',
        refunded: true,
      });
      const cash = storeStoppedOrderCancelledCopy(locale, {
        storeName: NAME,
        orderNumber: 'ORD-9',
        refunded: false,
      });
      for (const copy of [paid, cash]) {
        expect(copy.body).toContain(NAME);
        expect(copy.body).toContain('ORD-9');
      }
      expect(paid.body).not.toBe(cash.body);
    },
  );
});

describe('paid period ended (to the owner)', () => {
  it('English names the shop and says what stopped and how to trade again', () => {
    expect(subscriptionExpiredCopy('en', { name: NAME, openOrdersCancelled: true })).toEqual({
      title: `🛑 Your subscription for "${NAME}" has ended`,
      body: 'Your paid period has ended. Your offers are no longer on sale and your shop takes no new orders; your open orders are cancelled and their customers told. You can still log in and view your dashboard. Renew your plan from your dashboard to start selling again.',
    });
  });

  it.each(LOCALES)('%s names the shop and never calls anything free', locale => {
    for (const openOrdersCancelled of [true, false]) {
      const copy = subscriptionExpiredCopy(locale, { name: NAME, openOrdersCancelled });

      expect(copy.title).toContain(NAME);
      expect(`${copy.title} ${copy.body}`).not.toMatch(/free|gratuit|مجان/i);
      // Not the trial notice under another title.
      expect(copy.body).not.toBe(
        trialExpiredCopy(locale, { name: NAME, openOrdersCancelled }).body,
      );
    }
  });
});

describe('what the owner is told about the open orders when the trial or paid period ends', () => {
  const CANCELLED: Record<(typeof LOCALES)[number], string> = {
    en: 'open orders are cancelled and their customers told',
    fr: 'commandes en cours sont annulées et leurs clients prévenus',
    ar: 'وتُلغى الطلبات المفتوحة ويُبلَّغ أصحابها',
  };
  const KEPT: Record<(typeof LOCALES)[number], string> = {
    en: 'your open orders stay open and you can still finish them',
    fr: 'vos commandes en cours restent ouvertes et vous pouvez encore les honorer',
    ar: 'وتبقى طلباتك المفتوحة قائمة ويمكنك إتمامها',
  };

  describe.each([
    ['trial', trialExpiredCopy],
    ['paid period', subscriptionExpiredCopy],
  ])('%s', (_label, copyOf) => {
    it.each(LOCALES)(
      '%s says the orders were cancelled only when the stop cancels them',
      locale => {
        const cancelled = copyOf(locale, { name: NAME, openOrdersCancelled: true }).body;
        const kept = copyOf(locale, { name: NAME, openOrdersCancelled: false }).body;

        expect(cancelled).toContain(CANCELLED[locale]);
        expect(cancelled).not.toContain(KEPT[locale]);
        expect(kept).toContain(KEPT[locale]);
        expect(kept).not.toContain(CANCELLED[locale]);
      },
    );
  });
});

describe('order cancelled because the store stopped trading (to the driver)', () => {
  it('English names the order and the shop, and says not to collect it', () => {
    expect(
      storeStoppedDriverOrderCancelledCopy('en', { storeName: NAME, orderNumber: 'ORD-12345678' }),
    ).toEqual({
      title: 'Delivery cancelled',
      body: `Order ORD-12345678 was cancelled: "${NAME}" stopped trading. Do not go to collect it.`,
    });
  });

  it.each(['fr', 'ar'] as const)('%s carries the order number and the shop', locale => {
    const copy = storeStoppedDriverOrderCancelledCopy(locale, {
      storeName: NAME,
      orderNumber: 'ORD-9',
    });

    expect(copy.body).toContain('ORD-9');
    expect(copy.body).toContain(NAME);
  });
});

describe('a new order for the shop', () => {
  const ORDER = {
    orderNumber: 'ORD-42',
    itemCount: 3,
    deliveryMode: 'pickup' as const,
    pickupWindow: { start: '19:00', end: '21:00' },
  };

  it('English pins pickup, delivery, one item and an order with no window', () => {
    expect(merchantNewOrderCopy('en', ORDER)).toEqual({
      title: 'New order #ORD-42',
      body: '3 items to prepare, pickup 19:00 - 21:00.',
    });
    expect(merchantNewOrderCopy('en', { ...ORDER, itemCount: 1 }).body).toBe(
      '1 item to prepare, pickup 19:00 - 21:00.',
    );
    expect(merchantNewOrderCopy('en', { ...ORDER, deliveryMode: 'delivery' }).body).toBe(
      '3 items to prepare for delivery.',
    );
    expect(merchantNewOrderCopy('en', { ...ORDER, pickupWindow: undefined }).body).toBe(
      '3 items to prepare.',
    );
  });

  it('pins French and Arabic, pickup, delivery and no window', () => {
    expect(merchantNewOrderCopy('fr', ORDER)).toEqual({
      title: 'Nouvelle commande n° ORD-42',
      body: 'Articles à préparer : 3. Retrait de 19:00 à 21:00.',
    });
    expect(merchantNewOrderCopy('fr', { ...ORDER, deliveryMode: 'delivery' }).body).toBe(
      'Articles à préparer pour la livraison : 3.',
    );
    expect(merchantNewOrderCopy('fr', { ...ORDER, pickupWindow: undefined }).body).toBe(
      'Articles à préparer : 3.',
    );
    expect(merchantNewOrderCopy('ar', ORDER)).toEqual({
      title: 'طلب جديد رقم ORD-42',
      body: 'عدد المنتجات المطلوب تحضيرها: 3. الاستلام من 19:00 إلى 21:00.',
    });
    expect(merchantNewOrderCopy('ar', { ...ORDER, deliveryMode: 'delivery' }).body).toBe(
      'عدد المنتجات المطلوب تحضيرها للتوصيل: 3.',
    );
    expect(merchantNewOrderCopy('ar', { ...ORDER, pickupWindow: undefined }).body).toBe(
      'عدد المنتجات المطلوب تحضيرها: 3.',
    );
  });

  it.each(['en', 'fr', 'ar'] as const)(
    '%s: a delivery names no pickup window, even when the order carries one',
    locale => {
      const { body } = merchantNewOrderCopy(locale, { ...ORDER, deliveryMode: 'delivery' });
      expect(body).not.toContain('19:00');
    },
  );
});
