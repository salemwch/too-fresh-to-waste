/**
 * The words of account and establishment notices, per language.
 *
 * English is the copy these notices carried before localisation, unchanged.
 * French and Arabic translate it and must keep its meaning: what changed, the
 * reason the admin gave, what the reader can still do, and when. Change the
 * meaning in all three at once, or not at all.
 *
 * The same text serves email, push and in-app, so all three channels say the
 * same thing in the recipient's language (User.preferences.language).
 */
import { SocialPostKind, SocialPostRefusalReason } from '@foodwaste/shared';

import { DEFAULT_APP_LOCALE, type AppLocale } from '../../common/i18n/request-locale';
import type { ReviewHighlight } from '../../reviews/utils/review-highlights';
import { PRODUCT_NAME } from '../../common/constants/product.constant';

export interface NoticeCopy {
  title: string;
  body: string;
}

const isAppLocale = (value: unknown): value is AppLocale =>
  value === 'en' || value === 'fr' || value === 'ar';

/** A stored language, or English when it is missing or not one we write in. */
export function noticeLocale(value: unknown): AppLocale {
  return isAppLocale(value) ? value : DEFAULT_APP_LOCALE;
}

export const DATE_LOCALES: Readonly<Record<AppLocale, string>> = {
  // en-GB is what the English copy already used ("14 October 2026").
  en: 'en-GB',
  fr: 'fr-FR',
  // Maghreb Arabic: Latin digits and the month names used in Tunisia.
  ar: 'ar-TN',
};

/**
 * The calendar day in Tunisia, where the product runs. Deliberately not the
 * server's zone (UTC on Render): a trial ending at 23:30 UTC ends on the next
 * day for the merchant reading the notice.
 */
export function formatNoticeDate(date: Date, locale: AppLocale): string {
  return date.toLocaleDateString(DATE_LOCALES[locale], {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Africa/Tunis',
  });
}

/** "2 days" with each language's plural rules (Arabic has four forms here). */
function dayCount(days: number, locale: AppLocale): string {
  if (locale === 'fr') {
    return `${days} jour${days === 1 ? '' : 's'}`;
  }
  if (locale === 'ar') {
    if (days === 1) {
      return 'يوم واحد';
    }
    if (days === 2) {
      return 'يومين';
    }
    if (days >= 3 && days <= 10) {
      return `${days} أيام`;
    }
    return `${days} يومًا`;
  }
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** A date that can be printed, or undefined for a missing or invalid one. */
function printableDate(date: Date | undefined, locale: AppLocale): string | undefined {
  return date !== undefined && !Number.isNaN(date.getTime())
    ? formatNoticeDate(date, locale)
    : undefined;
}

/** A reason with something in it, trimmed; blank counts as none. */
function givenReason(reason: string | undefined): string | undefined {
  const trimmed = reason?.trim();
  return trimmed ? trimmed : undefined;
}

const NOT_SPECIFIED: Readonly<Record<AppLocale, string>> = {
  en: 'Not specified',
  fr: 'Non précisée',
  ar: 'غير محدد',
};

// ── Establishment approval ─────────────────────────────────────────────────

export function establishmentApprovedCopy(
  locale: AppLocale,
  p: { name: string; trialDays: number; trialEndsAt: Date | undefined },
): NoticeCopy {
  // A trial always has an end date once approved; without one the clause is dropped.
  const ends = printableDate(p.trialEndsAt, locale);
  switch (locale) {
    case 'fr':
      return {
        title: `🎉 Votre établissement « ${p.name} » a été approuvé !`,
        body: `Félicitations ! Votre établissement est approuvé et vous pouvez désormais créer des offres. Votre essai gratuit de ${p.trialDays} jours ${ends !== undefined ? `court jusqu'au ${ends}` : 'a commencé'}. Ensuite, abonnez-vous à une formule pour continuer.`,
      };
    case 'ar':
      return {
        title: `🎉 تمّت الموافقة على مؤسستك «${p.name}»!`,
        body: `تهانينا! تمّت الموافقة على مؤسستك ويمكنك الآن إنشاء العروض. ${ends !== undefined ? `تستمرّ فترتك التجريبية المجانية لمدة ${p.trialDays} يومًا حتى ${ends}` : `بدأت فترتك التجريبية المجانية لمدة ${p.trialDays} يومًا`}. بعد ذلك، اشترك في إحدى الباقات للمتابعة.`,
      };
    default:
      return {
        title: `🎉 Your establishment "${p.name}" has been approved!`,
        body: `Congratulations! Your establishment is approved and you can now create offers. Your ${p.trialDays}-day free trial ${ends !== undefined ? `runs until ${ends}` : 'has started'}. After that, subscribe to a plan to continue.`,
      };
  }
}

export function establishmentRejectedCopy(
  locale: AppLocale,
  p: { name: string; reason: string | undefined },
): NoticeCopy {
  const reason = givenReason(p.reason) ?? NOT_SPECIFIED[locale];
  switch (locale) {
    case 'fr':
      return {
        title: `❌ La demande de votre établissement « ${p.name} » n'a pas été approuvée`,
        body: `Nous avons le regret de vous informer que la demande de votre établissement n'a pas été approuvée. Motif : ${reason}`,
      };
    case 'ar':
      return {
        title: `❌ لم تتمّ الموافقة على طلب مؤسستك «${p.name}»`,
        body: `يؤسفنا إعلامك بأنّه لم تتمّ الموافقة على طلب مؤسستك. السبب: ${reason}`,
      };
    default:
      return {
        title: `❌ Your establishment "${p.name}" application was not approved`,
        body: `We regret to inform you that your establishment application was not approved. Reason: ${reason}`,
      };
  }
}

// ── Establishment status change ────────────────────────────────────────────

const ESTABLISHMENT_STATUS_LABELS: Readonly<Record<'fr' | 'ar', Readonly<Record<string, string>>>> =
  {
    fr: {
      pending: 'en attente',
      inactive: 'inactif',
      active: 'actif',
      suspended: 'suspendu',
      rejected: 'refusé',
    },
    ar: {
      pending: 'قيد المراجعة',
      inactive: 'غير نشط',
      active: 'نشط',
      suspended: 'موقوف',
      rejected: 'مرفوض',
    },
  };

/**
 * `status` is the EstablishmentStatus value. The English generic line shows the
 * raw value, as it always did; French and Arabic show a translated label.
 */
export function establishmentStatusCopy(
  locale: AppLocale,
  p: { name: string; status: string; reason: string | undefined },
): NoticeCopy {
  const copy = establishmentStatusBase(locale, p);
  if (givenReason(p.reason) === undefined) {
    return copy;
  }
  const contact: Record<AppLocale, string> = {
    en: ' Please contact support if you have any questions.',
    fr: " Contactez l'assistance si vous avez des questions.",
    ar: ' يُرجى التواصل مع الدعم إن كانت لديك أي أسئلة.',
  };
  return { ...copy, body: `${copy.body}${contact[locale]}` };
}

function establishmentStatusBase(
  locale: AppLocale,
  p: { name: string; status: string; reason: string | undefined },
): NoticeCopy {
  const reason = givenReason(p.reason);
  const hasReason = reason !== undefined;
  const reasonEn = hasReason ? `Reason: ${reason}` : '';
  const reasonFr = hasReason ? `Motif : ${reason}` : '';
  const reasonAr = hasReason ? `السبب: ${reason}` : '';

  if (locale === 'fr') {
    switch (p.status) {
      case 'active':
        return {
          title: `✅ Votre établissement « ${p.name} » est désormais actif`,
          body: 'Bonne nouvelle ! Votre établissement a été réactivé et il est de nouveau visible sur notre plateforme.',
        };
      case 'suspended':
        return {
          title: `⚠️ Votre établissement « ${p.name} » a été suspendu`,
          body: `Votre établissement a été suspendu temporairement. ${reasonFr}`,
        };
      case 'rejected':
        return {
          title: `❌ Votre établissement « ${p.name} » a été refusé`,
          body: `Le statut de votre établissement est passé à « refusé ». ${reasonFr}`,
        };
      default:
        return {
          title: `📢 Mise à jour du statut de « ${p.name} »`,
          body: `Le statut de votre établissement est désormais : ${ESTABLISHMENT_STATUS_LABELS.fr[p.status] ?? p.status}.`,
        };
    }
  }

  if (locale === 'ar') {
    switch (p.status) {
      case 'active':
        return {
          title: `✅ مؤسستك «${p.name}» نشطة الآن`,
          body: 'خبر سارّ! تمّت إعادة تفعيل مؤسستك وهي متاحة الآن على منصّتنا.',
        };
      case 'suspended':
        return {
          title: `⚠️ تمّ إيقاف مؤسستك «${p.name}»`,
          body: `تمّ إيقاف مؤسستك مؤقتًا. ${reasonAr}`,
        };
      case 'rejected':
        return {
          title: `❌ تمّ رفض مؤسستك «${p.name}»`,
          body: `تمّ تغيير حالة مؤسستك إلى «مرفوضة». ${reasonAr}`,
        };
      default:
        return {
          title: `📢 تحديث حالة «${p.name}»`,
          body: `تمّ تحديث حالة مؤسستك إلى: ${ESTABLISHMENT_STATUS_LABELS.ar[p.status] ?? p.status}.`,
        };
    }
  }

  switch (p.status) {
    case 'active':
      return {
        title: `✅ Your establishment "${p.name}" is now active`,
        body: 'Great news! Your establishment has been reactivated and is now live on our platform.',
      };
    case 'suspended':
      return {
        title: `⚠️ Your establishment "${p.name}" has been suspended`,
        body: `Your establishment has been temporarily suspended. ${reasonEn}`,
      };
    case 'rejected':
      return {
        title: `❌ Your establishment "${p.name}" has been rejected`,
        body: `Your establishment status has been changed to rejected. ${reasonEn}`,
      };
    default:
      return {
        title: `📢 Status update for "${p.name}"`,
        body: `Your establishment status has been updated to ${p.status}.`,
      };
  }
}

// ── Trial ──────────────────────────────────────────────────────────────────

export function trialExpiringSoonCopy(
  locale: AppLocale,
  p: { name: string; daysRemaining: number; trialEndsAt: Date },
): NoticeCopy {
  const ends = printableDate(p.trialEndsAt, locale);
  const days = dayCount(p.daysRemaining, locale);
  switch (locale) {
    case 'fr':
      return {
        title: `⏰ Votre essai gratuit se termine dans ${days}`,
        body: `L'essai gratuit de « ${p.name} » ${ends !== undefined ? `se termine le ${ends}` : 'se termine bientôt'}. Abonnez-vous à une formule pour continuer à utiliser la plateforme sans interruption.`,
      };
    case 'ar':
      return {
        title: `⏰ تنتهي فترتك التجريبية المجانية خلال ${days}`,
        body: `${ends !== undefined ? `تنتهي الفترة التجريبية المجانية لـ«${p.name}» في ${ends}` : `تنتهي الفترة التجريبية المجانية لـ«${p.name}» قريبًا`}. اشترك في إحدى الباقات لمواصلة استخدام المنصّة دون انقطاع.`,
      };
    default:
      return {
        title: `⏰ Your free trial ends in ${days}`,
        body: `Your free trial for "${p.name}" ${ends !== undefined ? `ends on ${ends}` : 'ends soon'}. Subscribe to a plan to continue using the platform without interruption.`,
      };
  }
}

/**
 * To the owner when an admin extended the trial. Says the new end, on the day
 * the trial banner and the expiring-soon notice print, and what to do before
 * it. Says nothing of selling again: an admin's stop in force may still hold
 * the store (`tradingStateAfter`).
 */
export function trialExtendedCopy(
  locale: AppLocale,
  p: { name: string; trialEndsAt: Date },
): NoticeCopy {
  const ends = printableDate(p.trialEndsAt, locale);
  switch (locale) {
    case 'fr':
      return {
        title: `📅 L'essai gratuit de « ${p.name} » est prolongé`,
        body: `Bonne nouvelle : l'essai gratuit de « ${p.name} » a été prolongé${ends !== undefined ? ` et se termine désormais le ${ends}` : ''}. Abonnez-vous à une formule avant cette date pour continuer à utiliser la plateforme sans interruption.`,
      };
    case 'ar':
      return {
        title: `📅 مُدِّدت الفترة التجريبية المجانية لـ«${p.name}»`,
        body: `خبر سارّ: مُدِّدت الفترة التجريبية المجانية لـ«${p.name}»${ends !== undefined ? ` وتنتهي الآن في ${ends}` : ''}. اشترك في إحدى الباقات قبل هذا التاريخ لمواصلة استخدام المنصّة دون انقطاع.`,
      };
    default:
      return {
        title: `📅 Your free trial for "${p.name}" has been extended`,
        body: `Good news: your free trial for "${p.name}" has been extended${ends !== undefined ? ` and now ends on ${ends}` : ''}. Subscribe to a plan before then to keep using the platform without interruption.`,
      };
  }
}

/**
 * What became of the open orders when a trial or paid period ended, per
 * locale: cancelled with their customers told only when the stop in force
 * cancels them; an admin's stop that keeps them leaves them open, and the
 * owner can still finish them. Present tense: a settle may leave a few for
 * the sweep, which cancels and tells them minutes later.
 */
function openOrdersLine(locale: AppLocale, cancelled: boolean): string {
  switch (locale) {
    case 'fr':
      return cancelled
        ? 'les commandes en cours sont annulées et leurs clients prévenus'
        : 'vos commandes en cours restent ouvertes et vous pouvez encore les honorer';
    case 'ar':
      return cancelled
        ? 'وتُلغى الطلبات المفتوحة ويُبلَّغ أصحابها'
        : 'وتبقى طلباتك المفتوحة قائمة ويمكنك إتمامها';
    default:
      return cancelled
        ? 'your open orders are cancelled and their customers told'
        : 'your open orders stay open and you can still finish them';
  }
}

/**
 * To the owner when the trial ended and the store stopped trading. Says what
 * stopped, what becomes of the open orders (`openOrdersCancelled`: what the
 * stop in force does with them), and how to trade again.
 */
export function trialExpiredCopy(
  locale: AppLocale,
  p: { name: string; openOrdersCancelled: boolean },
): NoticeCopy {
  const orders = openOrdersLine(locale, p.openOrdersCancelled);
  switch (locale) {
    case 'fr':
      return {
        title: `🛑 L'essai gratuit de « ${p.name} » est terminé`,
        body: `Votre essai gratuit de 2 mois est terminé. Vos offres ne sont plus en vente, et ${orders}. Vous pouvez toujours vous connecter et consulter votre tableau de bord. Abonnez-vous à une formule depuis votre tableau de bord pour vendre à nouveau.`,
      };
    case 'ar':
      return {
        title: `🛑 انتهت الفترة التجريبية المجانية لـ«${p.name}»`,
        body: `انتهت فترتك التجريبية المجانية التي امتدّت شهرين. لم تعد عروضك معروضة للبيع، ${orders}. لا يزال بإمكانك تسجيل الدخول والاطّلاع على لوحة التحكم. اشترك في إحدى الباقات من لوحة التحكم لتعود إلى البيع.`,
      };
    default:
      return {
        title: `🛑 Your free trial for "${p.name}" has ended`,
        body: `Your 2-month free trial has ended. Your offers are no longer on sale, and ${orders}. You can still log in and view your dashboard. Subscribe to a plan from your dashboard to start selling again.`,
      };
  }
}

/**
 * To the owner when a paid period ended and the store stopped trading. Says
 * what stopped (offers, new orders), what becomes of the open orders (as the
 * trial notice does), and how to trade again. Never calls anything free
 * (merchant pricing copy rule).
 */
export function subscriptionExpiredCopy(
  locale: AppLocale,
  p: { name: string; openOrdersCancelled: boolean },
): NoticeCopy {
  const orders = openOrdersLine(locale, p.openOrdersCancelled);
  switch (locale) {
    case 'fr':
      return {
        title: `🛑 L'abonnement de « ${p.name} » est terminé`,
        body: `Votre période payée est terminée. Vos offres ne sont plus en vente et votre boutique ne prend plus de nouvelles commandes ; ${orders}. Vous pouvez toujours vous connecter et consulter votre tableau de bord. Renouvelez votre formule depuis votre tableau de bord pour vendre à nouveau.`,
      };
    case 'ar':
      return {
        title: `🛑 انتهى اشتراك «${p.name}»`,
        body: `انتهت فترة اشتراكك المدفوعة. لم تعد عروضك معروضة للبيع ولم يعد متجرك يستقبل طلبات جديدة، ${orders}. لا يزال بإمكانك تسجيل الدخول والاطّلاع على لوحة التحكم. جدّد باقتك من لوحة التحكم لتعود إلى البيع.`,
      };
    default:
      return {
        title: `🛑 Your subscription for "${p.name}" has ended`,
        body: `Your paid period has ended. Your offers are no longer on sale and your shop takes no new orders; ${orders}. You can still log in and view your dashboard. Renew your plan from your dashboard to start selling again.`,
      };
  }
}

// ── Order cancelled because the store stopped trading ─────────────────────

/**
 * To the customer of each order a store stop cancelled. One message for every
 * reason (trial end, paid period end, suspension): the customer needs to know
 * the order will not happen and what becomes of their money, not why the
 * shop stopped.
 */
export function storeStoppedOrderCancelledCopy(
  locale: AppLocale,
  p: { storeName: string; orderNumber: string; refunded: boolean },
): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: 'Votre commande a été annulée',
        body: `« ${p.storeName} » ne prend plus de commandes : votre commande ${p.orderNumber} a été annulée. ${
          p.refunded ? 'Votre paiement vous sera remboursé.' : 'Vous n’avez rien à payer.'
        }`,
      };
    case 'ar':
      return {
        title: 'تم إلغاء طلبك',
        body: `«${p.storeName}» لم يعد يستقبل الطلبات، لذلك أُلغي طلبك ${p.orderNumber}. ${
          p.refunded ? 'سيُردّ إليك المبلغ الذي دفعته.' : 'لا يوجد ما تدفعه.'
        }`,
      };
    default:
      return {
        title: 'Your order was cancelled',
        body: `"${p.storeName}" is no longer taking orders, so your order ${p.orderNumber} was cancelled. ${
          p.refunded ? 'Your payment will be refunded.' : 'You have nothing to pay.'
        }`,
      };
  }
}

/**
 * To the driver of an accepted delivery a store stop cancelled: the order is
 * off, and the trip to the shop is not needed. The driver was unassigned in
 * the same transaction.
 */
export function storeStoppedDriverOrderCancelledCopy(
  locale: AppLocale,
  p: { storeName: string; orderNumber: string },
): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: 'Livraison annulée',
        body: `La commande ${p.orderNumber} a été annulée : « ${p.storeName} » a cessé son activité. Ne passez pas la récupérer.`,
      };
    case 'ar':
      return {
        title: 'أُلغي التوصيل',
        body: `أُلغي الطلب ${p.orderNumber} لأن «${p.storeName}» توقّف عن البيع. لا تذهب لاستلامه.`,
      };
    default:
      return {
        title: 'Delivery cancelled',
        body: `Order ${p.orderNumber} was cancelled: "${p.storeName}" stopped trading. Do not go to collect it.`,
      };
  }
}

// ── Account status ─────────────────────────────────────────────────────────

export type NoticeUserStatus = 'active' | 'suspended' | 'blocked' | 'pending';

export function userStatusCopy(
  locale: AppLocale,
  p: { status: NoticeUserStatus; reason: string | undefined },
): NoticeCopy {
  const reason = p.reason?.trim() ? p.reason : undefined;
  const extra = (text: string) => (reason !== undefined ? text : '');

  if (locale === 'fr') {
    const withReason = extra(` Motif : ${reason}.`);
    switch (p.status) {
      case 'active':
        return {
          title: 'Compte activé',
          body: `Votre compte a été activé et vous avez désormais accès à toutes les fonctionnalités de la plateforme.${withReason}`,
        };
      case 'suspended':
        return {
          title: 'Compte suspendu',
          body: `Votre compte a été suspendu temporairement.${withReason || " Contactez l'assistance pour en savoir plus."}`,
        };
      case 'blocked':
        return {
          title: 'Compte bloqué',
          body: `Votre compte a été bloqué.${withReason || " Contactez l'assistance pour obtenir de l'aide."}`,
        };
      case 'pending':
        return {
          title: 'Compte en cours de vérification',
          body: `Votre compte est passé en attente de vérification.${withReason || ' Nous vous préviendrons dès que la vérification sera terminée.'}`,
        };
    }
  }

  if (locale === 'ar') {
    const withReason = extra(` السبب: ${reason}.`);
    switch (p.status) {
      case 'active':
        return {
          title: 'تمّ تفعيل الحساب',
          body: `تمّ تفعيل حسابك ويمكنك الآن استخدام جميع ميزات المنصّة.${withReason}`,
        };
      case 'suspended':
        return {
          title: 'تمّ إيقاف الحساب',
          body: `تمّ إيقاف حسابك مؤقتًا.${withReason || ' يُرجى التواصل مع الدعم لمزيد من المعلومات.'}`,
        };
      case 'blocked':
        return {
          title: 'تمّ حظر الحساب',
          body: `تمّ حظر حسابك.${withReason || ' يُرجى التواصل مع الدعم للحصول على المساعدة.'}`,
        };
      case 'pending':
        return {
          title: 'الحساب قيد المراجعة',
          body: `تمّ تغيير حالة حسابك إلى قيد المراجعة.${withReason || ' سنُعلمك فور انتهاء المراجعة.'}`,
        };
    }
  }

  const withReason = extra(` Reason: ${reason}.`);
  switch (p.status) {
    case 'active':
      return {
        title: 'Account Activated',
        body: `Your account has been activated and you can now access all platform features.${withReason}`,
      };
    case 'suspended':
      return {
        title: 'Account Suspended',
        body: `Your account has been temporarily suspended.${withReason || ' Please contact support for more information.'}`,
      };
    case 'blocked':
      return {
        title: 'Account Blocked',
        body: `Your account has been blocked.${withReason || ' Please contact support for assistance.'}`,
      };
    case 'pending':
      return {
        title: 'Account Under Review',
        body: `Your account status has been changed to pending review.${withReason || ' We will notify you once the review is complete.'}`,
      };
  }
}

/** The short push sent with a suspension or block. */
export function userStatusCriticalCopy(
  locale: AppLocale,
  p: { status: 'suspended' | 'blocked'; reason: string | undefined },
): NoticeCopy {
  const reason = p.reason?.trim() ? p.reason : undefined;
  switch (locale) {
    case 'fr':
      return {
        title: 'Mise à jour importante de votre compte',
        body: `Votre compte a été ${p.status === 'blocked' ? 'bloqué' : 'suspendu'}. ${reason !== undefined ? `Motif : ${reason}` : 'Consultez vos e-mails pour plus de détails.'}`,
      };
    case 'ar':
      return {
        title: 'تحديث مهمّ لحسابك',
        body: `تمّ ${p.status === 'blocked' ? 'حظر' : 'إيقاف'} حسابك. ${reason !== undefined ? `السبب: ${reason}` : 'راجع بريدك الإلكتروني لمزيد من التفاصيل.'}`,
      };
    default:
      return {
        title: 'Important Account Update',
        body: `Your account has been ${p.status}. ${reason !== undefined ? `Reason: ${reason}` : 'Check your email for details.'}`,
      };
  }
}

// ── New review ─────────────────────────────────────────────────────────────

/**
 * The sentence a review reads as, written from its stars and highlights in
 * the reader's language. The consumer writes no text (owner, 2026-10-24).
 *
 * The same wording as the mobile app, which used to send this sentence as the
 * review's comment (apps/mobile/src/features/offers/utils/reviewComment.ts and
 * the `reviews.comment*`, `reviews.highlights.*`, `reviews.listSeparator` and
 * `reviews.listAnd` keys of its en / fr / ar locales). Change it there and here
 * together.
 */
interface ReviewSentenceCopy {
  plain: Readonly<Record<ReviewTone, string>>;
  /** `{h}` is where the joined highlights go. */
  withHighlights: Readonly<Record<ReviewTone, string>>;
  highlights: Readonly<Record<ReviewHighlight, string>>;
  separator: string;
  and: (head: string, last: string) => string;
}

type ReviewTone = 'great' | 'okay' | 'poor';

const REVIEW_SENTENCE_COPY: Readonly<Record<AppLocale, ReviewSentenceCopy>> = {
  en: {
    plain: {
      great: 'Great experience! Really enjoyed this surprise bag.',
      okay: 'Decent experience. The bag was okay overall.',
      poor: 'Disappointing experience. The bag did not meet my expectations.',
    },
    withHighlights: {
      great: '{h}! Really enjoyed this surprise bag.',
      okay: 'Liked: {h}. The bag was okay overall.',
      poor: 'Liked: {h}, but the bag did not meet my expectations.',
    },
    highlights: {
      food: 'Delicious food',
      value: 'Great value',
      staff: 'Friendly staff',
      packaged: 'Well packaged',
      pickup: 'Quick pickup',
      eco: 'Eco-friendly',
    },
    separator: ', ',
    and: (head, last) => `${head} and ${last}`,
  },
  fr: {
    plain: {
      great: 'Super expérience ! J’ai vraiment apprécié ce panier surprise.',
      okay: 'Expérience correcte. Le panier était bien dans l’ensemble.',
      poor: 'Expérience décevante. Le panier n’était pas à la hauteur de mes attentes.',
    },
    withHighlights: {
      great: '{h} ! J’ai vraiment apprécié ce panier surprise.',
      okay: 'J’ai aimé : {h}. Le panier était correct dans l’ensemble.',
      poor: 'J’ai aimé : {h}, mais le panier n’était pas à la hauteur de mes attentes.',
    },
    highlights: {
      food: 'Nourriture délicieuse',
      value: 'Bon rapport qualité-prix',
      staff: 'Personnel sympathique',
      packaged: 'Bien emballé',
      pickup: 'Retrait rapide',
      eco: 'Écoresponsable',
    },
    separator: ', ',
    and: (head, last) => `${head} et ${last}`,
  },
  ar: {
    plain: {
      great: 'تجربة رائعة! أعجبتني هذه السلة المفاجئة كثيرًا.',
      okay: 'تجربة مقبولة. كانت السلة جيدة إجمالًا.',
      poor: 'تجربة مخيبة. لم تكن السلة في مستوى توقعاتي.',
    },
    withHighlights: {
      great: '{h}! أعجبتني هذه السلة المفاجئة كثيرًا.',
      okay: 'أعجبني: {h}. كانت السلة جيدة إجمالًا.',
      poor: 'أعجبني: {h}، لكن السلة لم تكن في مستوى توقعاتي.',
    },
    highlights: {
      food: 'طعام لذيذ',
      value: 'قيمة ممتازة',
      staff: 'فريق ودود',
      packaged: 'تغليف جيد',
      pickup: 'استلام سريع',
      eco: 'صديق للبيئة',
    },
    separator: '، ',
    and: (head, last) => `${head} و${last}`,
  },
};

/** The apps' tones (mobile `toneFor`, web `review-text.ts`): 4 and up great, 3 and up okay, below poor. */
const reviewTone = (rating: number): ReviewTone => {
  if (rating >= 4) {
    return 'great';
  }
  return rating >= 3 ? 'okay' : 'poor';
};

/** "a", "a and b", "a, b and c", with the locale's separators. */
function joinHighlightLabels(labels: readonly string[], copy: ReviewSentenceCopy): string {
  if (labels.length <= 1) {
    return labels[0] ?? '';
  }
  return copy.and(labels.slice(0, -1).join(copy.separator), labels[labels.length - 1] ?? '');
}

export function reviewSentence(
  locale: AppLocale,
  rating: number,
  highlights: readonly ReviewHighlight[],
): string {
  const copy = REVIEW_SENTENCE_COPY[locale];
  const tone = reviewTone(rating);
  if (highlights.length === 0) {
    return copy.plain[tone];
  }
  const joined = joinHighlightLabels(
    highlights.map(h => copy.highlights[h]),
    copy,
  );
  return copy.withHighlights[tone].replace('{h}', joined);
}

/** A quoted stored comment is cut at about this many characters. */
const REVIEW_EXCERPT_MAX = 140;

/**
 * A stored comment's words, cut at a word boundary when they are long.
 * Whitespace runs collapse so a multi-line review reads as one line. Plain
 * text: the email escapes it where it renders the body.
 */
function reviewExcerpt(comment: string): string {
  const text = comment.replace(/\s+/gu, ' ').trim();
  if (text.length <= REVIEW_EXCERPT_MAX) {
    return text;
  }
  const cut = text.slice(0, REVIEW_EXCERPT_MAX);
  const lastSpace = cut.lastIndexOf(' ');
  // A single 140-character word is cut where it is rather than dropped.
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * What the review says, by the apps' rule (web `describeReviewText`, mobile
 * `reviewDisplayText`): a review from before structured reviews that has a
 * stored comment and no highlight shows that comment; every other review is
 * the sentence its stars and highlights make, in the reader's language. A
 * comment stored next to highlights was composed by the app from them, so the
 * sentence says the same thing in the reader's language.
 */
function reviewQuote(
  locale: AppLocale,
  p: { rating: number; highlights: readonly ReviewHighlight[]; comment?: string | null },
): string {
  const stored = p.comment?.trim() ?? '';
  if (p.highlights.length === 0 && stored.length > 0) {
    return reviewExcerpt(stored);
  }
  return reviewSentence(locale, p.rating, p.highlights);
}

/**
 * To the owner (and assigned manager) when a customer's review goes public.
 * Points to the Reviews page to read it. The review is quoted by the rule the
 * apps use (`reviewQuote`): its sentence, or a stored comment when it has no
 * highlight, collapsed and cut to an excerpt where the apps show it whole.
 */
export function newReviewCopy(
  locale: AppLocale,
  p: {
    name: string;
    rating: number;
    highlights: readonly ReviewHighlight[];
    comment?: string | null;
  },
): NoticeCopy {
  const sentence = reviewQuote(locale, p);
  switch (locale) {
    case 'fr':
      return {
        title: `Nouvel avis ${p.rating}/5 pour « ${p.name} »`,
        body: `Un client a laissé un avis sur ${p.name}. Retrouvez-le sur la page Avis de votre tableau de bord. Son avis : « ${sentence} »`,
      };
    case 'ar':
      return {
        title: `تقييم جديد ${p.rating}/5 لـ «${p.name}»`,
        body: `ترك أحد العملاء تقييمًا لـ ${p.name}. يمكنك الاطّلاع عليه في صفحة التقييمات في لوحة التحكم. التقييم: «${sentence}»`,
      };
    default:
      return {
        title: `New ${p.rating}/5 review for "${p.name}"`,
        body: `A customer reviewed ${p.name}. See it on the Reviews page of your dashboard. Their review: "${sentence}"`,
      };
  }
}

// ── Season prizes ───────────────────────────────────────────────────────────

/**
 * The push to a closed season's prize winner. "On the leaderboard", not "in
 * the vote": the vote chose the prize, the leaderboard chose the winners.
 *
 * `prizeName` is the prize as the winner reads it (the admin's variant in
 * their language, else the default name); without one the copy says "the
 * grand prize". The English with a name is the copy this push carried before
 * localisation, unchanged.
 */
export function seasonWinnerCopy(
  locale: AppLocale,
  p: { rank: number; prizeName: string | undefined },
): NoticeCopy {
  const named = p.prizeName?.trim() ? p.prizeName.trim() : undefined;
  switch (locale) {
    case 'fr':
      return {
        title: '🎉 Vous avez gagné un prix !',
        body: named
          ? `Vous avez terminé n° ${p.rank} du classement et gagné : ${named}. Réclamez votre prix dès maintenant !`
          : `Vous avez terminé n° ${p.rank} du classement et gagné le grand prix. Réclamez-le dès maintenant !`,
      };
    case 'ar':
      return {
        title: '🎉 لقد ربحت جائزة!',
        body: named
          ? `أنهيت الموسم في المرتبة ${p.rank} في الترتيب وربحت: ${named}. اطلب جائزتك الآن!`
          : `أنهيت الموسم في المرتبة ${p.rank} في الترتيب وربحت الجائزة الكبرى. اطلبها الآن!`,
      };
    default:
      return {
        title: '🎉 You won a prize!',
        body: named
          ? `You finished #${p.rank} on the leaderboard and won the ${named}. Claim your prize now!`
          : `You finished #${p.rank} on the leaderboard and won the grand prize. Claim it now!`,
      };
  }
}

/**
 * A week before a season ends, to a player inside the prize ranks who has not
 * saved the season's minimum bags yet (`SeasonQualifyReminderService`). The
 * Arabic and French bodies name the bags without a counted noun, so one form
 * reads right for every number.
 */
export function seasonQualifyReminderCopy(
  locale: AppLocale,
  p: { rank: number; bagsToQualify: number },
): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: 'Verrouillez votre place pour le grand prix',
        body: `Vous êtes n° ${p.rank}. Sacs à sauver encore avant la fin de la saison pour vous qualifier : ${p.bagsToQualify}.`,
      };
    case 'ar':
      return {
        title: 'ثبّت مكانك في الجائزة الكبرى',
        body: `أنت في المرتبة ${p.rank}. عدد الأكياس المتبقية لتتأهل قبل نهاية الموسم: ${p.bagsToQualify}.`,
      };
    default:
      return {
        title: 'Lock in your grand prize spot',
        body: `You're #${p.rank}. Save ${p.bagsToQualify} more ${p.bagsToQualify === 1 ? 'bag' : 'bags'} before the season ends to qualify for the grand prize.`,
      };
  }
}

// ── Social post links (SocialPostsService) ─────────────────────────────────

/** The shop's name, or null when it is missing or blank: the copy then leaves it out. */
const shopName = (shop: string): string | null => {
  const name = shop.trim();
  return name.length > 0 ? name : null;
};

/**
 * An admin or moderator approved a customer's post about a bag. `kind` is
 * what was approved (a moderator may approve a video as a photo). Without a
 * shop name (the shop was removed) the sentence leaves the shop out.
 */
export function socialPostApprovedCopy(
  locale: AppLocale,
  p: { points: number; kind: SocialPostKind; shop: string },
): NoticeCopy {
  const shop = shopName(p.shop);
  const video = p.kind === SocialPostKind.VIDEO;
  switch (locale) {
    case 'fr': {
      const what = video ? 'vidéo' : 'photo';
      return {
        title: `+${p.points} points ajoutés`,
        body: `Votre ${what}${shop ? ` sur ${shop}` : ''} a été approuvée. Merci pour le partage !`,
      };
    }
    case 'ar': {
      const what = video ? 'الفيديو' : 'الصورة';
      return {
        title: `أُضيفت نقاطك: +${p.points}`,
        body: `تمت الموافقة على ${what} الذي نشرته${shop ? ` عن ${shop}` : ''}. شكرًا على المشاركة!`,
      };
    }
    default:
      return {
        title: `+${p.points} points added`,
        body: `Your ${p.kind}${shop ? ` about ${shop}` : ''} was approved. Thank you for sharing!`,
      };
  }
}

/** Why the post was refused; `shop` is null when the shop's name is missing. */
const REFUSAL_REASON_COPY: Readonly<
  Record<AppLocale, Readonly<Record<SocialPostRefusalReason, (shop: string | null) => string>>>
> = {
  en: {
    [SocialPostRefusalReason.OUR_PAGE_NOT_TAGGED]: () =>
      "@toofreshtowaste isn't tagged on your post.",
    [SocialPostRefusalReason.SHOP_NOT_TAGGED]: shop =>
      `${shop ?? 'The shop'} isn't tagged on your post.`,
    [SocialPostRefusalReason.NOT_PUBLIC]: () => 'Your post is private or was deleted.',
    [SocialPostRefusalReason.NOT_THIS_BAG]: shop =>
      shop
        ? `Your post doesn't show the bag from ${shop}.`
        : "Your post doesn't show the bag you saved.",
    [SocialPostRefusalReason.LINK_ALREADY_USED]: () => 'This link was already sent.',
    [SocialPostRefusalReason.NOT_A_POST]: () => "This link doesn't open a post.",
    [SocialPostRefusalReason.ORDER_CANCELLED]: shop =>
      `Your order${shop ? ` from ${shop}` : ''} was cancelled or refunded, so this post can't earn points.`,
  },
  fr: {
    [SocialPostRefusalReason.OUR_PAGE_NOT_TAGGED]: () =>
      "@toofreshtowaste n'est pas identifié sur votre publication.",
    [SocialPostRefusalReason.SHOP_NOT_TAGGED]: shop =>
      `${shop ?? 'Le commerce'} n'est pas identifié sur votre publication.`,
    [SocialPostRefusalReason.NOT_PUBLIC]: () => 'Votre publication est privée ou a été supprimée.',
    [SocialPostRefusalReason.NOT_THIS_BAG]: shop =>
      shop
        ? `Votre publication ne montre pas le panier de ${shop}.`
        : 'Votre publication ne montre pas le panier que vous avez sauvé.',
    [SocialPostRefusalReason.LINK_ALREADY_USED]: () => 'Ce lien a déjà été envoyé.',
    [SocialPostRefusalReason.NOT_A_POST]: () => "Ce lien n'ouvre pas une publication.",
    [SocialPostRefusalReason.ORDER_CANCELLED]: shop =>
      `Votre commande${shop ? ` chez ${shop}` : ''} a été annulée ou remboursée, cette publication ne peut donc pas rapporter de points.`,
  },
  ar: {
    [SocialPostRefusalReason.OUR_PAGE_NOT_TAGGED]: () =>
      'لم تتم الإشارة إلى @toofreshtowaste في منشورك.',
    [SocialPostRefusalReason.SHOP_NOT_TAGGED]: shop =>
      `لم تتم الإشارة إلى ${shop ?? 'المحل'} في منشورك.`,
    [SocialPostRefusalReason.NOT_PUBLIC]: () => 'منشورك خاص أو تم حذفه.',
    [SocialPostRefusalReason.NOT_THIS_BAG]: shop =>
      shop ? `منشورك لا يُظهر الكيس من ${shop}.` : 'منشورك لا يُظهر الكيس الذي أنقذته.',
    [SocialPostRefusalReason.LINK_ALREADY_USED]: () => 'تم إرسال هذا الرابط من قبل.',
    [SocialPostRefusalReason.NOT_A_POST]: () => 'هذا الرابط لا يفتح منشورًا.',
    [SocialPostRefusalReason.ORDER_CANCELLED]: shop =>
      `تم إلغاء طلبك${shop ? ` من ${shop}` : ''} أو استرداده، لذلك لا يمكن لهذا المنشور أن يمنح نقاطًا.`,
  },
};

/**
 * An admin or moderator refused a post link. "Send another link" is said only
 * when `canResend`: the refused bag is still the customer's latest, so its
 * link box is open again. Never for `order_cancelled`: that order can earn
 * nothing, whatever is sent.
 */
export function socialPostRefusedCopy(
  locale: AppLocale,
  p: { reason: SocialPostRefusalReason; shop: string; canResend: boolean },
): NoticeCopy {
  const reason = REFUSAL_REASON_COPY[locale][p.reason](shopName(p.shop));
  const resend = p.canResend && p.reason !== SocialPostRefusalReason.ORDER_CANCELLED;
  switch (locale) {
    case 'fr':
      return {
        title: "Votre publication n'a pas été acceptée",
        body: resend ? `${reason} Vous pouvez envoyer un autre lien depuis Mes points.` : reason,
      };
    case 'ar':
      return {
        title: 'لم يتم قبول منشورك',
        body: resend ? `${reason} يمكنك إرسال رابط آخر من صفحة نقاطي.` : reason,
      };
    default:
      return {
        title: "Your post wasn't accepted",
        body: resend ? `${reason} You can send another link from My Points.` : reason,
      };
  }
}

// ── Today's Surprise Bags (DailyBagAlertsService) ──────────────────────────

/** One Surprise Bag today, as its alerts name it. */
export interface DailyBagCopyFacts {
  /** The bag's name, as the shop wrote it. */
  name: string;
  /** Today's number of bags: today's if set, otherwise the week's. */
  quantity: number;
  /** When the bags go on sale, `HH:mm` Tunis time. */
  saleTime: string;
}

/**
 * 20 minutes before a bag that asks every day goes on sale: one tap on the
 * dashboard puts it on sale. French and Arabic name the bags without a
 * counted noun, so one form reads right for every number. The Arabic names
 * the bags أكياس and the dashboard's button «انشر», as the dashboard does.
 */
export function dailyBagPromptCopy(locale: AppLocale, p: DailyBagCopyFacts): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: 'Publier vos paniers surprise ?',
        body: `${p.name} : paniers prévus pour ${p.saleTime} : ${p.quantity}. Ouvrez votre tableau de bord et touchez Publier pour les mettre en vente.`,
      };
    case 'ar':
      return {
        title: 'هل تنشر أكياسك المفاجئة؟',
        body: `${p.name}: عدد الأكياس المخطط لها على الساعة ${p.saleTime}: ${p.quantity}. افتح لوحة التحكم واضغط «انشر» لعرضها للبيع.`,
      };
    default:
      return {
        title: 'Publish your Surprise Bags?',
        body: `${p.name}: ${p.quantity} ${p.quantity === 1 ? 'bag' : 'bags'} planned for ${p.saleTime}. Open your dashboard and tap Publish to put them on sale.`,
      };
  }
}

/** 15 minutes before an automatic bag goes on sale by itself: still time to change or pause it. */
export function dailyBagAutoNoticeCopy(locale: AppLocale, p: DailyBagCopyFacts): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: 'Vos paniers surprise sont bientôt en vente',
        body: `${p.name} : paniers mis en vente automatiquement à ${p.saleTime} : ${p.quantity}. Modifiez-les ou mettez-les en pause avant.`,
      };
    case 'ar':
      return {
        title: 'أكياسك المفاجئة ستُعرض للبيع قريبًا',
        body: `${p.name}: عدد الأكياس التي ستُعرض للبيع تلقائيًا على الساعة ${p.saleTime}: ${p.quantity}. عدّلها أو أوقفها مؤقتًا قبل ذلك.`,
      };
    default:
      return {
        title: 'Your Surprise Bags go on sale soon',
        body: `${p.name}: ${p.quantity} ${p.quantity === 1 ? 'bag goes' : 'bags go'} on sale automatically at ${p.saleTime}. Change or pause them before then.`,
      };
  }
}

// ── A new order for the shop (MerchantOrderAlertService) ───────────────────

/** A new order, as the shop's alert names it. Never the pickup code: the alert shows on a lock screen. */
export interface MerchantNewOrderCopyFacts {
  orderNumber: string;
  /** Items to prepare: every line's quantity added up. */
  itemCount: number;
  deliveryMode: 'pickup' | 'delivery';
  /** The pickup window, `HH:mm` Tunis time, when the order has one. */
  pickupWindow?: { start: string; end: string } | undefined;
}

/**
 * The alert a shop gets when an order can be prepared. French and Arabic give
 * the count after a colon, so one form reads right for every number, as the
 * Surprise Bag alerts do.
 */
export function merchantNewOrderCopy(locale: AppLocale, p: MerchantNewOrderCopyFacts): NoticeCopy {
  const window = p.deliveryMode === 'pickup' ? p.pickupWindow : undefined;
  const delivery = p.deliveryMode === 'delivery';
  switch (locale) {
    case 'fr':
      return {
        title: `Nouvelle commande n° ${p.orderNumber}`,
        body: delivery
          ? `Articles à préparer pour la livraison : ${p.itemCount}.`
          : `Articles à préparer : ${p.itemCount}.${window ? ` Retrait de ${window.start} à ${window.end}.` : ''}`,
      };
    case 'ar':
      return {
        title: `طلب جديد رقم ${p.orderNumber}`,
        body: delivery
          ? `عدد المنتجات المطلوب تحضيرها للتوصيل: ${p.itemCount}.`
          : `عدد المنتجات المطلوب تحضيرها: ${p.itemCount}.${window ? ` الاستلام من ${window.start} إلى ${window.end}.` : ''}`,
      };
    default: {
      const items = `${p.itemCount} ${p.itemCount === 1 ? 'item' : 'items'} to prepare`;
      return {
        title: `New order #${p.orderNumber}`,
        body: delivery
          ? `${items} for delivery.`
          : `${items}${window ? `, pickup ${window.start} - ${window.end}` : ''}.`,
      };
    }
  }
}

// ── The HTML wrapper around these notices ──────────────────────────────────

export interface NoticeWrapperCopy {
  viewDetails: string;
  rights: string;
  why: string;
}

/** Wording kept as it shipped (including the year); translations keep its meaning. */
export function noticeWrapperCopy(locale: AppLocale): NoticeWrapperCopy {
  switch (locale) {
    case 'fr':
      return {
        viewDetails: 'Voir les détails',
        rights: `© 2024 ${PRODUCT_NAME}. Tous droits réservés.`,
        why: 'Vous recevez cet e-mail car vous êtes abonné à nos notifications.',
      };
    case 'ar':
      return {
        viewDetails: 'عرض التفاصيل',
        rights: `© 2024 ${PRODUCT_NAME}. جميع الحقوق محفوظة.`,
        why: 'تصلك هذه الرسالة لأنك مشترك في إشعاراتنا.',
      };
    default:
      return {
        viewDetails: 'View Details',
        rights: `© 2024 ${PRODUCT_NAME}. All rights reserved.`,
        why: "You're receiving this email because you're subscribed to our notifications.",
      };
  }
}
