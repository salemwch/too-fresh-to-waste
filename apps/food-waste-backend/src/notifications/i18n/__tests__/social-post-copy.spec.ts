/**
 * The social post decision push (SocialPostsService) in every language, for
 * every kind and every refusal reason, with and without the shop's name, and
 * with and without the "send another link" sentence.
 */
import { SocialPostKind, SocialPostRefusalReason } from '@foodwaste/shared';

import type { AppLocale } from '../../../common/i18n/request-locale';
import { socialPostApprovedCopy, socialPostRefusedCopy } from '../notification-copy';

const LOCALES: readonly AppLocale[] = ['en', 'fr', 'ar'];
const KINDS = Object.values(SocialPostKind);
const REASONS = Object.values(SocialPostRefusalReason);
const SHOP = 'Boulangerie Ennasr';
/** A shop that was removed (''), or whose name is blank. */
const NO_SHOPS = ['', '   '];

const RESEND: Readonly<Record<AppLocale, string>> = {
  en: 'You can send another link from My Points.',
  fr: 'Vous pouvez envoyer un autre lien depuis Mes points.',
  ar: 'يمكنك إرسال رابط آخر من صفحة نقاطي.',
};

/** The reasons whose sentence names the shop when it is known. */
const NAMES_THE_SHOP: ReadonlySet<SocialPostRefusalReason> = new Set([
  SocialPostRefusalReason.SHOP_NOT_TAGGED,
  SocialPostRefusalReason.NOT_THIS_BAG,
  SocialPostRefusalReason.ORDER_CANCELLED,
]);

/** Reads as a sentence: something said, no placeholder, no gap where a value was missing. */
function expectWellFormed(text: string): void {
  expect(text.trim().length).toBeGreaterThan(0);
  expect(text).toBe(text.trim());
  expect(text).not.toMatch(/\{|\}|undefined|null|NaN/);
  expect(text).not.toMatch(/ {2}/);
  // "from ." / "de ." / "about ,": a space before a full stop or comma means a value is missing.
  expect(text).not.toMatch(/\s[.,،]/);
}

describe('socialPostApprovedCopy', () => {
  describe.each(LOCALES)('%s', locale => {
    it.each(KINDS)('names the points and the shop for a %s', kind => {
      const copy = socialPostApprovedCopy(locale, { points: 30, kind, shop: SHOP });

      expectWellFormed(copy.title);
      expectWellFormed(copy.body);
      expect(copy.title).toContain('30');
      expect(copy.body).toContain(SHOP);
    });

    it.each(KINDS.flatMap(kind => NO_SHOPS.map(shop => [kind, shop] as const)))(
      'leaves the shop out of a %s when its name is %j',
      (kind, shop) => {
        const copy = socialPostApprovedCopy(locale, { points: 15, kind, shop });

        expectWellFormed(copy.body);
        expect(copy.body).toBe(copy.body.replace(/\s+/g, ' '));
      },
    );

    it('says which kind was approved', () => {
      const video = socialPostApprovedCopy(locale, {
        points: 30,
        kind: SocialPostKind.VIDEO,
        shop: SHOP,
      });
      const photo = socialPostApprovedCopy(locale, {
        points: 15,
        kind: SocialPostKind.PHOTO,
        shop: SHOP,
      });
      expect(video.body).not.toBe(photo.body);
    });
  });

  it.each(KINDS)('is translated into Arabic for a %s, not left in English', kind => {
    const en = socialPostApprovedCopy('en', { points: 30, kind, shop: SHOP });
    const ar = socialPostApprovedCopy('ar', { points: 30, kind, shop: SHOP });
    expect(ar.title).not.toBe(en.title);
    expect(ar.body).not.toBe(en.body);
  });

  it.each<[SocialPostKind, string, string]>([
    [SocialPostKind.VIDEO, SHOP, `Your video about ${SHOP} was approved. Thank you for sharing!`],
    [SocialPostKind.PHOTO, '', 'Your photo was approved. Thank you for sharing!'],
  ])('reads, in English, for a %s at %j', (kind, shop, body) => {
    expect(socialPostApprovedCopy('en', { points: 30, kind, shop }).body).toBe(body);
  });

  it.each<[AppLocale, string]>([
    ['fr', 'Votre vidéo a été approuvée. Merci pour le partage !'],
    ['ar', 'تمت الموافقة على الفيديو الذي نشرته. شكرًا على المشاركة!'],
  ])('reads, in %s, without a shop', (locale, body) => {
    expect(
      socialPostApprovedCopy(locale, { points: 30, kind: SocialPostKind.VIDEO, shop: '' }).body,
    ).toBe(body);
  });
});

describe('socialPostRefusedCopy', () => {
  describe.each(LOCALES)('%s', locale => {
    it.each(REASONS)('gives a reason for %s, naming the shop where it matters', reason => {
      const copy = socialPostRefusedCopy(locale, { reason, shop: SHOP, canResend: false });

      expectWellFormed(copy.title);
      expectWellFormed(copy.body);
      if (NAMES_THE_SHOP.has(reason)) {
        expect(copy.body).toContain(SHOP);
      } else {
        expect(copy.body).not.toContain(SHOP);
      }
    });

    it.each(REASONS.flatMap(reason => NO_SHOPS.map(shop => [reason, shop] as const)))(
      'gives a reason for %s without the shop when its name is %j',
      (reason, shop) => {
        const copy = socialPostRefusedCopy(locale, { reason, shop, canResend: true });

        expectWellFormed(copy.body);
        expect(copy.body).toBe(copy.body.replace(/\s+/g, ' '));
      },
    );

    it.each(REASONS.filter(r => r !== SocialPostRefusalReason.ORDER_CANCELLED))(
      'says "send another link" for %s only while the box is open again',
      reason => {
        const open = socialPostRefusedCopy(locale, { reason, shop: SHOP, canResend: true });
        const moved = socialPostRefusedCopy(locale, { reason, shop: SHOP, canResend: false });

        expect(open.body.endsWith(` ${RESEND[locale]}`)).toBe(true);
        expect(moved.body).not.toContain(RESEND[locale]);
        expect(open.body).toBe(`${moved.body} ${RESEND[locale]}`);
      },
    );

    it('never says "send another link" for a cancelled order, whatever the box', () => {
      for (const canResend of [true, false]) {
        const copy = socialPostRefusedCopy(locale, {
          reason: SocialPostRefusalReason.ORDER_CANCELLED,
          shop: SHOP,
          canResend,
        });
        expect(copy.body).not.toContain(RESEND[locale]);
      }
    });

    it('gives every reason its own sentence', () => {
      const bodies = REASONS.map(
        reason => socialPostRefusedCopy(locale, { reason, shop: SHOP, canResend: false }).body,
      );
      expect(new Set(bodies).size).toBe(REASONS.length);
    });
  });

  it.each(REASONS)('is translated into Arabic for %s, not left in English', reason => {
    const en = socialPostRefusedCopy('en', { reason, shop: SHOP, canResend: true });
    const ar = socialPostRefusedCopy('ar', { reason, shop: SHOP, canResend: true });
    expect(ar.title).not.toBe(en.title);
    expect(ar.body).not.toBe(en.body);
  });

  it.each<[SocialPostRefusalReason, string, boolean, string]>([
    [
      SocialPostRefusalReason.SHOP_NOT_TAGGED,
      '',
      true,
      "The shop isn't tagged on your post. You can send another link from My Points.",
    ],
    [SocialPostRefusalReason.NOT_THIS_BAG, '', false, "Your post doesn't show the bag you saved."],
    [
      SocialPostRefusalReason.ORDER_CANCELLED,
      SHOP,
      true,
      `Your order from ${SHOP} was cancelled or refunded, so this post can't earn points.`,
    ],
    [
      SocialPostRefusalReason.ORDER_CANCELLED,
      '',
      false,
      "Your order was cancelled or refunded, so this post can't earn points.",
    ],
  ])('reads, in English, for %s at %j (box open: %s)', (reason, shop, canResend, body) => {
    expect(socialPostRefusedCopy('en', { reason, shop, canResend }).body).toBe(body);
  });

  it.each<[AppLocale, SocialPostRefusalReason, string]>([
    [
      'fr',
      SocialPostRefusalReason.SHOP_NOT_TAGGED,
      "Le commerce n'est pas identifié sur votre publication.",
    ],
    ['ar', SocialPostRefusalReason.SHOP_NOT_TAGGED, 'لم تتم الإشارة إلى المحل في منشورك.'],
    [
      'fr',
      SocialPostRefusalReason.ORDER_CANCELLED,
      'Votre commande a été annulée ou remboursée, cette publication ne peut donc pas rapporter de points.',
    ],
    [
      'ar',
      SocialPostRefusalReason.ORDER_CANCELLED,
      'تم إلغاء طلبك أو استرداده، لذلك لا يمكن لهذا المنشور أن يمنح نقاطًا.',
    ],
  ])('reads, in %s, for %s without a shop', (locale, reason, body) => {
    expect(socialPostRefusedCopy(locale, { reason, shop: '', canResend: false }).body).toBe(body);
  });
});
