import {
  COPY_TEXT_MAX,
  FAVORITE_BACK_COPY_SLOTS,
  FAVORITE_BACK_FRAME_SLOTS,
  FAVORITE_BACK_PHRASE_SLOTS,
  type FavoriteBackCopySlot,
  type FavoriteBackFrameSlot,
  type FavoriteBackPhraseSlot,
} from '@foodwaste/shared';

import { APP_LOCALES, type AppLocale } from '../../../../common/i18n/request-locale';
import { isRecord } from '../../../../common/utils/is-record.util';
import type { SlotRule } from '../../copy/copy-guard';

/** One wording per locale (owner, 2026-10-29); the A/B PR adds variants and reads these as A. Slot names live in '@foodwaste/shared'. */
export const FRAME_SLOTS = FAVORITE_BACK_FRAME_SLOTS;
type FrameSlot = FavoriteBackFrameSlot;
export type PhraseSlot = FavoriteBackPhraseSlot;
export type CopySlot = FavoriteBackCopySlot;
export const COPY_SLOTS: readonly CopySlot[] = FAVORITE_BACK_COPY_SLOTS;
const PHRASE_SLOTS = FAVORITE_BACK_PHRASE_SLOTS;

const FRAME_TOKENS = ['shop', 'price', 'stock', 'pickup', 'emoji'] as const;

/** The tokens each slot may and must hold. Code-only. */
export const SLOT_RULES: Readonly<Record<CopySlot, SlotRule>> = {
  title: { allowed: FRAME_TOKENS, required: [], urgency: false },
  body: { allowed: FRAME_TOKENS, required: ['shop', 'price', 'pickup'], urgency: false },
  priceDiscount: {
    allowed: ['newPrice', 'oldPrice'],
    required: ['newPrice', 'oldPrice'],
    urgency: false,
  },
  priceOnly: { allowed: ['newPrice'], required: ['newPrice'], urgency: false },
  stockScarce: { allowed: ['left'], required: ['left'], urgency: true },
  stockPlenty: { allowed: ['left'], required: ['left'], urgency: false },
  pickupToday: { allowed: ['until'], required: ['until'], urgency: false },
  pickupTomorrow: { allowed: ['from', 'until'], required: ['until'], urgency: false },
  pickupDate: { allowed: ['date', 'until'], required: ['date', 'until'], urgency: false },
};

export interface LocaleCopy {
  title: string;
  body: string;
  phrases: Readonly<Record<PhraseSlot, string>>;
}
export type MessageCopy = Readonly<Record<AppLocale, LocaleCopy>>;

/** The admin's words for some slots of one locale; a slot left out is the code default. */
interface LocaleCopyOverride {
  title?: string;
  body?: string;
  phrases?: Partial<Record<PhraseSlot, string>>;
}
export type CopyOverride = Partial<Record<AppLocale, LocaleCopyOverride>>;
/** Every message's override, as one settings version stores it. */
export interface CopyOverrides {
  favorite_back?: CopyOverride;
}

const isFrameSlot = (slot: CopySlot): slot is FrameSlot => slot === 'title' || slot === 'body';

export function slotText(copy: LocaleCopy, slot: CopySlot): string {
  return isFrameSlot(slot) ? copy[slot] : copy.phrases[slot];
}

export function overrideText(
  override: CopyOverride | undefined,
  locale: AppLocale,
  slot: CopySlot,
): string | undefined {
  const local = override?.[locale];
  return isFrameSlot(slot) ? local?.[slot] : local?.phrases?.[slot];
}

export function withSlot(copy: LocaleCopy, slot: CopySlot, text: string): LocaleCopy {
  return isFrameSlot(slot)
    ? { ...copy, [slot]: text }
    : { ...copy, phrases: { ...copy.phrases, [slot]: text } };
}

/** The slot's path inside a locale of the override ("body", "phrases.priceOnly"), prefixed with the locale. */
export function slotPath(locale: AppLocale, slot: CopySlot): string {
  return isFrameSlot(slot) ? `${locale}.${slot}` : `${locale}.phrases.${slot}`;
}

export function mergeCopy(defaults: MessageCopy, override: CopyOverride | undefined): MessageCopy {
  const mergeLocale = (locale: AppLocale): LocaleCopy =>
    COPY_SLOTS.reduce((copy, slot) => {
      const text = overrideText(override, locale, slot);
      return text === undefined ? copy : withSlot(copy, slot, text);
    }, defaults[locale]);
  return { en: mergeLocale('en'), fr: mergeLocale('fr'), ar: mergeLocale('ar') };
}

interface CopyInputError {
  field: string;
  code:
    'VALIDATION_INVALID' | 'VALIDATION_NOT_ALLOWED' | 'VALIDATION_TEXT' | 'VALIDATION_MAX_LENGTH';
  params?: { max: number };
}

/**
 * An override from a request body or a stored row, keeping only known
 * locales, frame parts and phrases with string values. Only known keys are
 * ever written, so a `__proto__` key is refused like any unknown one. A stored
 * row is read through this too, its errors ignored: a malformed slot is the
 * code default.
 */
export function parseCopyOverride(value: unknown): {
  override: CopyOverride;
  errors: CopyInputError[];
} {
  const errors: CopyInputError[] = [];
  const override: CopyOverride = {};
  if (!isRecord(value)) {
    return { override, errors: [{ field: 'copy', code: 'VALIDATION_INVALID' }] };
  }
  const text = (field: string, raw: unknown): string | undefined => {
    if (typeof raw !== 'string') {
      errors.push({ field, code: 'VALIDATION_TEXT' });
      return undefined;
    }
    if (raw.length > COPY_TEXT_MAX) {
      errors.push({ field, code: 'VALIDATION_MAX_LENGTH', params: { max: COPY_TEXT_MAX } });
      return undefined;
    }
    return raw;
  };
  for (const [localeKey, localeValue] of Object.entries(value)) {
    const base = `copy.${localeKey}`;
    const locale = APP_LOCALES.find(known => known === localeKey);
    if (locale === undefined) {
      errors.push({ field: base, code: 'VALIDATION_NOT_ALLOWED' });
      continue;
    }
    if (!isRecord(localeValue)) {
      errors.push({ field: base, code: 'VALIDATION_INVALID' });
      continue;
    }
    const local: LocaleCopyOverride = {};
    for (const [key, section] of Object.entries(localeValue)) {
      const field = `${base}.${key}`;
      const part = FRAME_SLOTS.find(known => known === key);
      if (part !== undefined) {
        const written = text(field, section);
        if (written !== undefined) {
          local[part] = written;
        }
      } else if (key === 'phrases' && !isRecord(section)) {
        errors.push({ field, code: 'VALIDATION_INVALID' });
      } else if (key === 'phrases' && isRecord(section)) {
        const phrases: Partial<Record<PhraseSlot, string>> = {};
        for (const [phraseKey, raw] of Object.entries(section)) {
          const phrase = PHRASE_SLOTS.find(known => known === phraseKey);
          if (phrase === undefined) {
            errors.push({ field: `${field}.${phraseKey}`, code: 'VALIDATION_NOT_ALLOWED' });
            continue;
          }
          const written = text(`${field}.${phraseKey}`, raw);
          if (written !== undefined) {
            phrases[phrase] = written;
          }
        }
        local.phrases = phrases;
      } else {
        errors.push({ field, code: 'VALIDATION_NOT_ALLOWED' });
      }
    }
    override[locale] = local;
  }
  return { override, errors };
}
