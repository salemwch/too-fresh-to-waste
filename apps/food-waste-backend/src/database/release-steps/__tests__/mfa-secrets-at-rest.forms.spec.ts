import { randomBytes } from 'crypto';

import { MfaSecretVault, sha256Hex } from '../../../auth/utils/mfa-secret-vault';
import {
  SECRET_FIELDS,
  asArray,
  conversionOf,
  formsOf,
  guardKeys,
  newCensus,
  report,
  secretForm,
  tally,
  type Census,
} from '../mfa-secrets-at-rest.forms';

/**
 * The pure part of the two-step release step, driven with a real vault.
 * Keys are drawn per run (no key literal in the repository) and never logged.
 */
const newKey = (): string => randomBytes(32).toString('base64');
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const USER = '6730a1b2c3d4e5f601234567';
const OTHER_USER = '6730a1b2c3d4e5f601234568';

const currentKey = newKey();
const previousKey = newKey();
const unconfiguredKey = newKey();
const vault = new MfaSecretVault(currentKey, previousKey);
const previous = new MfaSecretVault(previousKey);
const unconfigured = new MfaSecretVault(unconfiguredKey);
/** Only the current key: what opens here was sealed under the current key. */
const currentOnly = new MfaSecretVault(currentKey);

const bare = (code: string): string => sha256Hex(code);

/** One byte of the ciphertext flipped: the value no longer authenticates. */
const altered = (sealed: string): string => {
  const parts = sealed.split(':');
  const bytes = Buffer.from(parts[5] as string, 'base64url');
  bytes[0] = (bytes[0] as number) ^ 1;
  parts[5] = bytes.toString('base64url');
  return parts.join(':');
};

const opened = (sealed: unknown, userId = USER): unknown =>
  currentOnly.openTotpSecret(String(sealed), userId);

describe('asArray', () => {
  it('keeps an array as it is', () => {
    const value = [1, 'a'];
    expect(asArray(value)).toBe(value);
  });

  it.each([undefined, null, {}, 'abc', 3])('reads %p as an empty list', value => {
    expect(asArray(value)).toEqual([]);
  });
});

describe('newCensus', () => {
  it('starts with nothing counted, and each census is its own', () => {
    const a = newCensus();
    const b = newCensus();
    tally(a, { form: 'legacy' });
    expect(b).toEqual({
      byKeyId: new Map(),
      legacy: 0,
      unreadable: 0,
      apartUsers: 0,
      apartValues: 0,
    });
    expect(a.byKeyId).not.toBe(b.byKeyId);
  });
});

describe('tally', () => {
  it.each([
    ['none', { form: 'none' } as const, { byKeyId: new Map(), legacy: 0, unreadable: 0 }],
    ['legacy', { form: 'legacy' } as const, { byKeyId: new Map(), legacy: 1, unreadable: 0 }],
    [
      'sealed',
      { form: 'sealed', keyId: 'abcdef012345' } as const,
      { byKeyId: new Map([['abcdef012345', 1]]), legacy: 0, unreadable: 0 },
    ],
    [
      'unreadable',
      { form: 'unreadable' } as const,
      { byKeyId: new Map(), legacy: 0, unreadable: 1 },
    ],
  ])('counts a %s value where it belongs', (_label, form, counted) => {
    const census = newCensus();
    tally(census, form);
    expect(census).toEqual({ ...counted, apartUsers: 0, apartValues: 0 });
  });

  it('adds up values under the same key id, apart from another key id', () => {
    const census = newCensus();
    tally(census, { form: 'sealed', keyId: 'aaaaaaaaaaaa' });
    tally(census, { form: 'sealed', keyId: 'aaaaaaaaaaaa' });
    tally(census, { form: 'sealed', keyId: 'bbbbbbbbbbbb' });
    tally(census, { form: 'legacy' });
    tally(census, { form: 'legacy' });
    expect([...census.byKeyId.entries()]).toEqual([
      ['aaaaaaaaaaaa', 2],
      ['bbbbbbbbbbbb', 1],
    ]);
    expect(census.legacy).toBe(2);
  });
});

describe('secretForm', () => {
  it('a plaintext secret is legacy', () => {
    expect(secretForm(SECRET, USER, vault)).toEqual({ form: 'legacy' });
  });

  it.each([
    ['the current key', () => vault.sealTotpSecret(SECRET, USER), () => vault.currentKeyId],
    ['the previous key', () => previous.sealTotpSecret(SECRET, USER), () => previous.currentKeyId],
  ])('a secret sealed for its account under %s is sealed under that key', (_l, seal, keyId) => {
    expect(secretForm(seal(), USER, vault)).toEqual({ form: 'sealed', keyId: keyId() });
  });

  it('a secret sealed for another account, under a configured key, is unreadable', () => {
    expect(secretForm(vault.sealTotpSecret(SECRET, OTHER_USER), USER, vault)).toEqual({
      form: 'unreadable',
    });
  });

  it('an altered secret under a configured key is unreadable', () => {
    expect(secretForm(altered(vault.sealTotpSecret(SECRET, USER)), USER, vault)).toEqual({
      form: 'unreadable',
    });
  });

  it('without a vault, a secret sealed for another account stays counted under its key', () => {
    expect(secretForm(vault.sealTotpSecret(SECRET, OTHER_USER), USER, null)).toEqual({
      form: 'sealed',
      keyId: vault.currentKeyId,
    });
  });

  it('a secret under a key that is not configured stays sealed under that key id (the guard sees it)', () => {
    expect(secretForm(unconfigured.sealTotpSecret(SECRET, USER), USER, vault)).toEqual({
      form: 'sealed',
      keyId: unconfigured.currentKeyId,
    });
  });

  it('an unknown enc format is unreadable', () => {
    expect(secretForm('enc:v9:whatever', USER, vault)).toEqual({ form: 'unreadable' });
  });

  it.each([undefined, null, '', 42, {}])('%p is no value (none)', value => {
    expect(secretForm(value, USER, vault)).toEqual({ form: 'none' });
  });
});

describe('formsOf', () => {
  it('an empty record holds no value: one none per secret field', () => {
    expect(formsOf(USER, {}, vault)).toEqual(SECRET_FIELDS.map(() => ({ form: 'none' })));
  });

  it('reads totpSecret then pendingTotpSecret', () => {
    expect(
      formsOf(
        USER,
        { totpSecret: SECRET, pendingTotpSecret: previous.sealTotpSecret(SECRET, USER) },
        vault,
      ),
    ).toEqual([{ form: 'legacy' }, { form: 'sealed', keyId: previous.currentKeyId }]);
  });

  it('reads each legacy method: its secret, then its codes; an entry that is not an object holds nothing', () => {
    const forms = formsOf(
      USER,
      {
        methods: [
          { type: 'totp', secret: SECRET, backupCodes: [bare('A'), vault.pepperCode('B')] },
          'not an object',
          null,
          { type: 'totp', secret: vault.sealTotpSecret(SECRET, OTHER_USER) },
          { type: 'sms', backupCodes: 'not a list' },
        ],
      },
      vault,
    );
    expect(forms).toEqual([
      { form: 'none' },
      { form: 'none' },
      { form: 'legacy' },
      { form: 'legacy' },
      { form: 'sealed', keyId: vault.currentKeyId },
      { form: 'none' },
      { form: 'none' },
      { form: 'unreadable' },
      { form: 'none' },
    ]);
  });

  it('reads the top-level backup codes, whatever their form', () => {
    expect(
      formsOf(
        USER,
        {
          backupCodes: [bare('A'), previous.pepperCode('B'), 'not-a-hash', 7],
        },
        vault,
      ).slice(SECRET_FIELDS.length),
    ).toEqual([
      { form: 'legacy' },
      { form: 'sealed', keyId: previous.currentKeyId },
      { form: 'unreadable' },
      { form: 'none' },
    ]);
  });

  it('methods and codes that are not lists hold nothing', () => {
    expect(formsOf(USER, { methods: { secret: SECRET }, backupCodes: bare('A') }, vault)).toEqual([
      { form: 'none' },
      { form: 'none' },
    ]);
  });
});

describe('report', () => {
  const NOT_CONFIGURED_ID = '000000000000';

  const census = (overrides: Partial<Census>): Census => ({ ...newCensus(), ...overrides });

  // The id order alone would put the current key after 000...: whatever the
  // order the ids were counted in, the current key comes first.
  it.each([
    ['counted last', () => [previous.currentKeyId, NOT_CONFIGURED_ID, vault.currentKeyId]],
    ['counted first', () => [vault.currentKeyId, previous.currentKeyId, NOT_CONFIGURED_ID]],
    ['counted between', () => [NOT_CONFIGURED_ID, vault.currentKeyId, previous.currentKeyId]],
  ])(
    'lists the current key first (%s), then the others by id, each with its role, then legacy',
    (_label, order) => {
      const counts: Record<string, number> = {
        [vault.currentKeyId]: 5,
        [previous.currentKeyId]: 2,
        [NOT_CONFIGURED_ID]: 1,
      };
      const lines: string[] = [];
      report(
        census({
          byKeyId: new Map(order().map(id => [id, counts[id] as number])),
          legacy: 3,
        }),
        vault,
        line => lines.push(line),
      );
      expect(lines).toEqual([
        `key ${vault.currentKeyId} (current): 5 value(s)`,
        `key ${NOT_CONFIGURED_ID} (NOT CONFIGURED): 1 value(s)`,
        `key ${previous.currentKeyId} (previous): 2 value(s)`,
        'legacy (plaintext secrets, bare code hashes): 3 value(s)',
      ]);
    },
  );

  it('says nothing of unreadable or apart values while there are none', () => {
    const lines: string[] = [];
    report(newCensus(), vault, line => lines.push(line));
    expect(lines).toEqual(['legacy (plaintext secrets, bare code hashes): 0 value(s)']);
  });

  it('counts unreadable values and users apart once there are some', () => {
    const lines: string[] = [];
    report(census({ unreadable: 2, apartUsers: 1, apartValues: 4 }), vault, line =>
      lines.push(line),
    );
    expect(lines).toEqual([
      'legacy (plaintext secrets, bare code hashes): 0 value(s)',
      'unreadable (unknown format, or sealed for another account or altered; left as they are): 2 value(s)',
      '1 user(s) with an _id that is not an ObjectId: 4 value(s), counted apart and left as they are',
    ]);
  });
});

describe('guardKeys', () => {
  it('passes when every stored key id is the current or the previous key', () => {
    const counted = newCensus();
    counted.byKeyId.set(vault.currentKeyId, 3);
    counted.byKeyId.set(previous.currentKeyId, 1);
    expect(guardKeys(counted, vault)).toBeUndefined();
  });

  it('passes when nothing sealed is stored', () => {
    expect(guardKeys(newCensus(), vault)).toBeUndefined();
  });

  it('fails naming each unknown key id and its count, never a key', () => {
    const other = new MfaSecretVault(newKey());
    const counted = newCensus();
    counted.byKeyId.set(vault.currentKeyId, 9);
    counted.byKeyId.set(unconfigured.currentKeyId, 3);
    counted.byKeyId.set(other.currentKeyId, 1);

    let message = '';
    try {
      guardKeys(counted, vault);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(
      `(3 under key ${unconfigured.currentKeyId}, 1 under key ${other.currentKeyId})`,
    );
    expect(message).toMatch(/^two-step values stored under a key neither MFA_ENCRYPTION_KEY/);
    expect(message).toContain('Nothing was converted.');
    expect(message).not.toContain(`under key ${vault.currentKeyId}`);
    for (const key of [currentKey, previousKey, unconfiguredKey]) {
      expect(message).not.toContain(key);
    }
  });

  it('fails on a single value under one unknown key id, beside the configured ones', () => {
    const counted = newCensus();
    counted.byKeyId.set(vault.currentKeyId, 4);
    counted.byKeyId.set(previous.currentKeyId, 2);
    counted.byKeyId.set(unconfigured.currentKeyId, 1);
    expect(() => guardKeys(counted, vault)).toThrow(
      `(1 under key ${unconfigured.currentKeyId}): set the key that wrote them`,
    );
  });
});

describe('conversionOf', () => {
  it.each(SECRET_FIELDS)('seals a plaintext %s under the current key, for its account', field => {
    const { expected, set } = conversionOf(USER, { [field]: SECRET }, vault);
    expect(expected).toEqual({ [`mfaSettings.${field}`]: SECRET });
    expect(Object.keys(set)).toEqual([`mfaSettings.${field}`]);
    expect(opened(set[`mfaSettings.${field}`])).toEqual({ ok: true, secret: SECRET });
    expect(opened(set[`mfaSettings.${field}`], OTHER_USER)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it.each(SECRET_FIELDS)('re-seals a previous-key %s under the current key', field => {
    const before = previous.sealTotpSecret(SECRET, USER);
    const { expected, set } = conversionOf(USER, { [field]: before }, vault);
    expect(expected).toEqual({ [`mfaSettings.${field}`]: before });
    expect(String(set[`mfaSettings.${field}`]).split(':')[2]).toBe(vault.currentKeyId);
    expect(opened(set[`mfaSettings.${field}`])).toEqual({ ok: true, secret: SECRET });
  });

  it.each([
    ['already under the current key', () => vault.sealTotpSecret(SECRET, USER)],
    ['under a key not configured', () => unconfigured.sealTotpSecret(SECRET, USER)],
    ['sealed for another account', () => vault.sealTotpSecret(SECRET, OTHER_USER)],
    ['not a string', () => 42],
    ['empty', () => ''],
  ])('leaves a secret %s', (_label, stored) => {
    expect(
      conversionOf(USER, { totpSecret: stored(), pendingTotpSecret: stored() }, vault),
    ).toEqual({
      expected: {},
      set: {},
    });
  });

  it('legacy methods: the secret resealed, the codes dropped, an unchanged method and a non-object entry kept', () => {
    const methods = [
      { type: 'totp', secret: SECRET, backupCodes: [bare('A')] },
      { type: 'sms', enabled: true },
      'not an object',
    ];
    const { expected, set } = conversionOf(USER, { methods }, vault);

    expect(expected).toEqual({ 'mfaSettings.methods': methods });
    expect(expected['mfaSettings.methods']).toBe(methods);
    const next = set['mfaSettings.methods'] as Record<string, unknown>[];
    expect(Object.keys(set)).toEqual(['mfaSettings.methods']);
    expect(next).toHaveLength(3);
    expect(next[0]).toEqual({ type: 'totp', secret: expect.any(String) });
    expect(opened(next[0]?.['secret'])).toEqual({ ok: true, secret: SECRET });
    expect(next[1]).toEqual({ type: 'sms', enabled: true });
    expect(next[2]).toBe('not an object');
    // What was read stays as read: the write is conditional on it.
    expect(methods[0]).toEqual({ type: 'totp', secret: SECRET, backupCodes: [bare('A')] });
  });

  it('legacy methods: codes alone are enough to change them', () => {
    const sealed = vault.sealTotpSecret(SECRET, USER);
    const { set } = conversionOf(
      USER,
      { methods: [{ type: 'totp', secret: sealed, backupCodes: [vault.pepperCode('A')] }] },
      vault,
    );
    expect(set).toEqual({ 'mfaSettings.methods': [{ type: 'totp', secret: sealed }] });
  });

  it('legacy methods with nothing to change are not written', () => {
    expect(
      conversionOf(
        USER,
        {
          methods: [
            { type: 'totp', secret: vault.sealTotpSecret(SECRET, USER), backupCodes: [] },
            { type: 'sms' },
            7,
          ],
        },
        vault,
      ),
    ).toEqual({ expected: {}, set: {} });
  });

  it('wraps bare code hashes under the current key and keeps every other entry', () => {
    const fromPrevious = previous.pepperCode('C');
    const codes = [bare('A'), vault.pepperCode('B'), fromPrevious, 'not-a-hash', 7];
    const { expected, set } = conversionOf(USER, { backupCodes: codes }, vault);
    expect(expected).toEqual({ 'mfaSettings.backupCodes': codes });
    expect(set).toEqual({
      'mfaSettings.backupCodes': [
        vault.pepperCode('A'),
        vault.pepperCode('B'),
        fromPrevious,
        'not-a-hash',
        7,
      ],
    });
  });

  it('codes already upgraded are not written', () => {
    expect(
      conversionOf(USER, { backupCodes: [vault.pepperCode('A'), previous.pepperCode('B')] }, vault),
    ).toEqual({ expected: {}, set: {} });
  });

  it('converts every field of one user together', () => {
    const { set } = conversionOf(
      USER,
      {
        totpSecret: SECRET,
        pendingTotpSecret: previous.sealTotpSecret(SECRET, USER),
        methods: [{ secret: SECRET }],
        backupCodes: [bare('A')],
      },
      vault,
    );
    expect(Object.keys(set).sort()).toEqual([
      'mfaSettings.backupCodes',
      'mfaSettings.methods',
      'mfaSettings.pendingTotpSecret',
      'mfaSettings.totpSecret',
    ]);
  });

  it.each([
    ['an empty record', {}],
    ['methods and codes that are not lists', { methods: { secret: SECRET }, backupCodes: 'x' }],
  ])('nothing to do for %s', (_label, mfa) => {
    expect(conversionOf(USER, mfa, vault)).toEqual({ expected: {}, set: {} });
  });
});
