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
import { DEFAULT_APP_LOCALE, type AppLocale } from '../../common/i18n/request-locale';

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

const DATE_LOCALES: Readonly<Record<AppLocale, string>> = {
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

export function trialExpiredCopy(locale: AppLocale, p: { name: string }): NoticeCopy {
  switch (locale) {
    case 'fr':
      return {
        title: `🛑 L'essai gratuit de « ${p.name} » est terminé`,
        body: 'Votre essai gratuit de 2 mois est terminé. Vous pouvez toujours vous connecter et consulter votre tableau de bord, mais la création de nouvelles offres est suspendue. Abonnez-vous à une formule depuis votre tableau de bord pour réactiver votre compte.',
      };
    case 'ar':
      return {
        title: `🛑 انتهت الفترة التجريبية المجانية لـ«${p.name}»`,
        body: 'انتهت فترتك التجريبية المجانية التي امتدّت شهرين. لا يزال بإمكانك تسجيل الدخول والاطّلاع على لوحة التحكم، لكنّ إنشاء عروض جديدة متوقّف مؤقتًا. اشترك في إحدى الباقات من لوحة التحكم لإعادة تفعيل حسابك.',
      };
    default:
      return {
        title: `🛑 Your free trial for "${p.name}" has ended`,
        body: 'Your 2-month free trial has ended. You can still log in and view your dashboard, but creating new offers is paused. Subscribe to a plan from your dashboard to reactivate your account.',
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

/** Longest excerpt of the review quoted in the notice, in characters. */
export const REVIEW_EXCERPT_MAX = 140;

/**
 * The review's words, cut at a word boundary when they are long. Whitespace
 * runs collapse so a multi-line review reads as one line in a subject or push.
 */
export function reviewExcerpt(comment: string): string {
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
 * To the owner (and assigned manager) when a customer's review goes public.
 * Points to the Reviews page to read it, not to reply: the web dashboard has no
 * reply form yet, only reporting.
 */
export function newReviewCopy(
  locale: AppLocale,
  p: { name: string; rating: number; comment: string },
): NoticeCopy {
  const excerpt = reviewExcerpt(p.comment);
  switch (locale) {
    case 'fr':
      return {
        title: `Nouvel avis ${p.rating}/5 pour « ${p.name} »`,
        body: `Un client a laissé un avis sur ${p.name}. Retrouvez-le sur la page Avis de votre tableau de bord. Son avis : « ${excerpt} »`,
      };
    case 'ar':
      return {
        title: `تقييم جديد ${p.rating}/5 لـ «${p.name}»`,
        body: `ترك أحد العملاء تقييمًا لـ ${p.name}. يمكنك الاطّلاع عليه في صفحة التقييمات في لوحة التحكم. نصّ التقييم: «${excerpt}»`,
      };
    default:
      return {
        title: `New ${p.rating}/5 review for "${p.name}"`,
        body: `A customer reviewed ${p.name}. See it on the Reviews page of your dashboard. Their words: "${excerpt}"`,
      };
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
        rights: '© 2024 Too Fresh To Waste. Tous droits réservés.',
        why: 'Vous recevez cet e-mail car vous êtes abonné à nos notifications.',
      };
    case 'ar':
      return {
        viewDetails: 'عرض التفاصيل',
        rights: '© 2024 Too Fresh To Waste. جميع الحقوق محفوظة.',
        why: 'تصلك هذه الرسالة لأنك مشترك في إشعاراتنا.',
      };
    default:
      return {
        viewDetails: 'View Details',
        rights: '© 2024 Too Fresh To Waste. All rights reserved.',
        why: "You're receiving this email because you're subscribed to our notifications.",
      };
  }
}
