import type { ErrorCode } from '../../../../common/errors/catalog/en';
import { APP_LOCALES, type AppLocale } from '../../../../common/i18n/request-locale';
import {
  checkNotification,
  checkTemplate,
  GUARD_ERROR_CODES,
  type GuardFailure,
} from '../../copy/copy-guard';

import { FAVORITE_BACK_DEFAULT_COPY } from './favorite-back.copy';
import { worstCaseCases } from './favorite-back.fixtures';
import { renderFavoriteBack } from './favorite-back.render';
import {
  COPY_SLOTS,
  type CopyOverride,
  type CopySlot,
  mergeCopy,
  overrideText,
  SLOT_RULES,
  slotPath,
} from './favorite-back.slots';

/** One refusal, in the validation pipe's field-error shape: the filter translates `code` with `params`. */
interface CopyViolation {
  field: string;
  code: ErrorCode;
  params: Readonly<Record<string, string | number>>;
}

const extraParams = (failure: GuardFailure): Record<string, string | number> => ({
  ...(failure.token !== undefined ? { token: failure.token } : {}),
  ...(failure.word !== undefined ? { word: failure.word } : {}),
  ...(failure.max !== undefined ? { max: failure.max } : {}),
});

/**
 * Save time, server side. Every locale of a changed slot is written; every
 * written slot passes the template check; then the merged copy renders all 72
 * worst cases inside the limits. Each slot, locale and rule is reported once.
 */
export function validateFavoriteBackCopy(override: CopyOverride): CopyViolation[] {
  const found = new Map<string, CopyViolation>();
  const add = (
    locale: AppLocale,
    slot: CopySlot,
    code: ErrorCode,
    extra: Record<string, string | number> = {},
  ) => {
    const field = `copy.${slotPath(locale, slot)}`;
    const key = `${field}|${code}`;
    if (!found.has(key)) {
      found.set(key, { field, code, params: { slot, locale, ...extra } });
    }
  };
  for (const slot of COPY_SLOTS) {
    const written = APP_LOCALES.filter(
      locale => overrideText(override, locale, slot) !== undefined,
    );
    if (written.length === 0) {
      continue;
    }
    for (const locale of APP_LOCALES) {
      const text = overrideText(override, locale, slot);
      if (text === undefined) {
        add(locale, slot, 'NOTIFICATION_COPY_LOCALE_MISSING');
        continue;
      }
      for (const failure of checkTemplate(text, SLOT_RULES[slot])) {
        add(locale, slot, GUARD_ERROR_CODES[failure.rule], extraParams(failure));
      }
    }
  }
  if (found.size > 0) {
    return [...found.values()];
  }
  const merged = mergeCopy(FAVORITE_BACK_DEFAULT_COPY, override);
  for (const { facts, choice } of worstCaseCases()) {
    const rendered = renderFavoriteBack(merged[choice.locale], facts, choice);
    for (const failure of checkNotification(rendered)) {
      add(
        choice.locale,
        failure.part ?? 'body',
        GUARD_ERROR_CODES[failure.rule],
        extraParams(failure),
      );
    }
  }
  return [...found.values()];
}
