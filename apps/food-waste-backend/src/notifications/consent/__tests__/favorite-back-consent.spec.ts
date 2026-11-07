/**
 * What a stored preference document means for the favourite-back consent: one
 * function every reader uses (the engine at dispatch, the consent routes, the
 * stats), so a document written before consent existed means the same thing
 * everywhere. There is no backfill; this mapping is the migration.
 */
import {
  type ConsentReadable,
  CONSENT_SNOOZE_MS,
  CONSENT_TEXT_VERSION_PATTERN,
  favoriteBackConsentOf,
  masterPushOn,
  offersPushOf,
  promptEligibleOf,
} from '../favorite-back-consent';

const AT = new Date('2026-10-29T10:00:00.000Z');
const DAY = 86_400_000;
const days = (n: number): Date => new Date(AT.getTime() + n * DAY);
const read = (doc: unknown) => favoriteBackConsentOf(doc as ConsentReadable);

describe('favoriteBackConsentOf', () => {
  it.each([
    ['no document', null, { status: 'unknown' }],
    ['a document with no consent and no channels', {}, { status: 'unknown' }],
    ['the offers push switch on', { channels: { offers: { push: true } } }, { status: 'unknown' }],
    [
      'the offers push key missing',
      { channels: { offers: { email: true } } },
      { status: 'unknown' },
    ],
    [
      'no offers channel at all',
      { channels: { order_updates: { push: false } } },
      { status: 'unknown' },
    ],
    [
      'the master push switch off (consent is a separate layer)',
      { globalPushEnabled: false, channels: { offers: { push: true } } },
      { status: 'unknown' },
    ],
    [
      'the old offers switch turned off, before consent existed',
      { channels: { offers: { push: false } } },
      { status: 'revoked', source: 'legacy_off' },
    ],
    [
      'the old offers switch off, read from a hydrated Map',
      { channels: new Map([['offers', { push: false }]]) },
      { status: 'revoked', source: 'legacy_off' },
    ],
    [
      'a malformed stored status, with the old switch off',
      { consents: { favoriteBack: { status: 'yes' } }, channels: { offers: { push: false } } },
      { status: 'revoked', source: 'legacy_off' },
    ],
  ])('reads %s as %j', (_case, doc, expected) => {
    expect(read(doc)).toEqual(expected);
  });

  it.each(['unknown', 'granted', 'revoked'] as const)(
    'returns a stored %s consent with its evidence, even over the old switch',
    status => {
      const stored = {
        status,
        source: 'settings',
        textVersion: 'sheet-v1',
        updatedAt: AT,
        snoozedUntil: days(30),
      };

      expect(
        read({ consents: { favoriteBack: stored }, channels: { offers: { push: false } } }),
      ).toEqual(stored);
    },
  );

  it('drops evidence fields it cannot read instead of passing them on', () => {
    expect(
      read({
        consents: {
          favoriteBack: { status: 'granted', source: 'web', textVersion: 7, updatedAt: 'x' },
        },
      }),
    ).toEqual({ status: 'granted' });
  });
});

describe('offersPushOf', () => {
  it.each([
    [{ offers: { push: false } }, false],
    [{ offers: { push: true } }, true],
    [{ offers: {} }, undefined],
    [new Map([['offers', { push: true }]]), true],
    [null, undefined],
    ['offers', undefined],
  ])('reads %p as %p', (channels, expected) => {
    expect(offersPushOf(channels)).toBe(expected);
  });
});

describe('masterPushOn', () => {
  it.each<[string, ConsentReadable | null | undefined, boolean]>([
    ['stored true', { globalPushEnabled: true }, true],
    ['stored false', { globalPushEnabled: false }, false],
    ['missing', {}, false],
    ['null', { globalPushEnabled: null }, false],
    ['truthy but not true', { globalPushEnabled: 'true' }, false],
    ['no document', null, false],
    ['undefined', undefined, false],
  ])('%s', (_case, prefs, expected) => {
    expect(masterPushOn(prefs)).toBe(expected);
  });
});

describe('promptEligibleOf', () => {
  it.each([
    ['unknown, never snoozed', { status: 'unknown' as const }, AT, true],
    [
      'unknown, snoozed 30 days, 29 days later',
      { status: 'unknown' as const, snoozedUntil: days(30) },
      days(29),
      false,
    ],
    [
      'unknown, snoozed 30 days, 31 days later',
      { status: 'unknown' as const, snoozedUntil: days(30) },
      days(31),
      true,
    ],
    [
      'unknown, at the exact end of the snooze',
      { status: 'unknown' as const, snoozedUntil: days(30) },
      days(30),
      true,
    ],
    ['granted', { status: 'granted' as const }, AT, false],
    ['revoked', { status: 'revoked' as const }, AT, false],
    [
      'revoked by the old switch',
      { status: 'revoked' as const, source: 'legacy_off' as const },
      AT,
      false,
    ],
  ])('%s: %p', (_case, consent, now, expected) => {
    expect(promptEligibleOf(consent, now)).toBe(expected);
  });

  it('snoozes for exactly 30 days', () => {
    expect(CONSENT_SNOOZE_MS).toBe(30 * DAY);
  });
});

describe('CONSENT_TEXT_VERSION_PATTERN', () => {
  it.each([
    ['one letter', 'a'],
    ['one digit', '7'],
    ['two characters', 'v1'],
    ['dots, dashes and underscores inside', 'V1.2_rc-3'],
    ['exactly 32 characters', `a${'b'.repeat(31)}`],
  ])('accepts %s', (_label, version) => {
    expect(CONSENT_TEXT_VERSION_PATTERN.test(version)).toBe(true);
  });

  it.each([
    ['nothing', ''],
    ['33 characters', `a${'b'.repeat(32)}`],
    ['a leading dash', '-v1'],
    ['a leading dot', '.v1'],
    ['junk before a valid version', '!v1'],
    ['junk after a valid version', 'v1!'],
    ['a space inside', 'v 1'],
    ['markup', 'v1<b>'],
    ['a line break after it', 'v1\n'],
  ])('refuses %s', (_label, version) => {
    expect(CONSENT_TEXT_VERSION_PATTERN.test(version)).toBe(false);
  });
});
