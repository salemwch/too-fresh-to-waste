import type { SeasonLockableField } from '@foodwaste/shared';

/**
 * Whether a locked season field was sent with the value the season already
 * holds. Such a field is not a change: the update accepts it and writes
 * nothing for it. (An unchanged start date (L11) and an unchanged discount
 * percent were already accepted; those two are still written back.) Only a
 * different value is refused (`FIELD_LOCKED_AFTER_ACTIVATION`).
 *
 * Prizes are compared on the fields the admin form sends (the stored prize
 * also carries `_id` and `prizeId`, which the votes point at). An unchanged
 * prize list is never written back, so those ids stay the same.
 */
export function isUnchangedSeasonField(
  field: SeasonLockableField,
  sent: unknown,
  stored: unknown,
): boolean {
  switch (field) {
    case 'cycleStartDate':
    case 'cycleEndDate':
      return sameInstant(sent, stored);
    case 'prizes':
      return samePrizes(sent, stored);
    case 'minimumBags':
    case 'seasonBagTarget':
    case 'recipientCount':
      return typeof sent === 'number' && sent === stored;
  }
}

function sameInstant(sent: unknown, stored: unknown): boolean {
  if (typeof sent !== 'string' || !(stored instanceof Date)) {
    return false;
  }
  const time = new Date(sent).getTime();
  return !Number.isNaN(time) && time === stored.getTime();
}

/** The prize fields an admin sets, in `CreatePrizeOptionDto`. */
const PRIZE_TEXT_FIELDS = ['name', 'description', 'category', 'value'] as const;
const PRIZE_LOCALISED_FIELDS = ['nameI18n', 'descriptionI18n'] as const;
const LOCALES = ['fr', 'ar'] as const;

function samePrizes(sent: unknown, stored: unknown): boolean {
  if (!Array.isArray(sent) || !Array.isArray(stored) || sent.length !== stored.length) {
    return false;
  }
  return sent.every((prize, i) => samePrize(asRecord(prize), asRecord(stored[i])));
}

function samePrize(sent: Record<string, unknown>, stored: Record<string, unknown>): boolean {
  return (
    PRIZE_TEXT_FIELDS.every(key => sent[key] === stored[key]) &&
    blankAsAbsent(sent['imageUrl']) === blankAsAbsent(stored['imageUrl']) &&
    PRIZE_LOCALISED_FIELDS.every(key => {
      const a = asRecord(sent[key]);
      const b = asRecord(stored[key]);
      return LOCALES.every(locale => blankAsAbsent(a[locale]) === blankAsAbsent(b[locale]));
    })
  );
}

/** The form clears an optional text by sending '' (`imageUrl` is validated only when non-empty). */
function blankAsAbsent(value: unknown): unknown {
  return value === '' || value === null ? undefined : value;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return {};
  }
  // A Mongoose subdocument reads its fields through getters; toObject gives plain values.
  const maybeDoc = value as { toObject?: () => unknown };
  const plain = typeof maybeDoc.toObject === 'function' ? maybeDoc.toObject() : value;
  return plain as Record<string, unknown>;
}
