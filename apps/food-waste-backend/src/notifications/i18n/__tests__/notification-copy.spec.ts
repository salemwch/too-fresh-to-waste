/**
 * Account and establishment notices in the recipient's language.
 *
 * English is pinned to the exact wording these notices had before they were
 * localised: account status and approval copy must not change meaning by
 * accident. French and Arabic must carry the same facts (the name, the reason
 * an admin gave, the date).
 */
import {
  establishmentApprovedCopy,
  establishmentRejectedCopy,
  establishmentStatusCopy,
  formatNoticeDate,
  newReviewCopy,
  REVIEW_EXCERPT_MAX,
  reviewExcerpt,
  noticeLocale,
  noticeWrapperCopy,
  trialExpiredCopy,
  trialExpiringSoonCopy,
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
    expect(trialExpiredCopy('en', { name: NAME }).title).toBe(
      `🛑 Your free trial for "${NAME}" has ended`,
    );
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
      trialExpiredCopy(locale, { name: NAME }),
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
    },
  );
});

describe('new review notice', () => {
  const COMMENT = 'Warm croissants and a friendly team.';

  it.each(LOCALES)('%s: names the shop and the rating, and quotes the review', locale => {
    const copy = newReviewCopy(locale, { name: NAME, rating: 4, comment: COMMENT });
    expect(copy.title).toContain(NAME);
    expect(copy.title).toContain('4/5');
    expect(copy.body).toContain(COMMENT);
  });

  it('English wording', () => {
    expect(newReviewCopy('en', { name: NAME, rating: 2, comment: COMMENT })).toEqual({
      title: 'New 2/5 review for "Boulangerie Lac"',
      body: 'A customer reviewed Boulangerie Lac. See it on the Reviews page of your dashboard. Their words: "Warm croissants and a friendly team."',
    });
  });

  describe('reviewExcerpt', () => {
    it('keeps a review of exactly the limit whole', () => {
      const text = 'a'.repeat(REVIEW_EXCERPT_MAX);
      expect(reviewExcerpt(text)).toBe(text);
    });

    it('cuts one character past the limit at the last word, with an ellipsis', () => {
      const words = `${'word '.repeat(28)}x`; // 141 characters
      expect(words).toHaveLength(REVIEW_EXCERPT_MAX + 1);
      const excerpt = reviewExcerpt(words);
      expect(excerpt.endsWith('word…')).toBe(true);
      expect(excerpt.length).toBeLessThanOrEqual(REVIEW_EXCERPT_MAX + 1);
    });

    it('cuts a single over-long word where it is rather than dropping it', () => {
      expect(reviewExcerpt('b'.repeat(200))).toBe(`${'b'.repeat(REVIEW_EXCERPT_MAX)}…`);
    });

    it('reads a multi-line review as one line', () => {
      expect(reviewExcerpt('  Good\n\nbread\t and   cake  ')).toBe('Good bread and cake');
    });
  });
});
