import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'crypto';

import {
  MFA_DEVELOPMENT_KEY,
  MfaSecretVault,
  allowsMfaDevelopmentKey,
  describeMfaKeyDefect,
  isBareCodeHash,
  isSealedTotpSecret,
  mfaVaultFromEnv,
  parseMfaSecretsAtRest,
  sha256Hex,
  storedCodeForm,
  storedSecretForm,
} from '../mfa-secret-vault';

/**
 * The one module that encrypts, decrypts, peppers and checks two-step
 * secrets (R1, `.claude/work/merchant-signup-followups.md`). Keys are drawn
 * per run: no key literal sits in the repository.
 */
const newKey = (): string => randomBytes(32).toString('base64');
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const USER = '6730a1b2c3d4e5f601234567';
const OTHER_USER = '6730a1b2c3d4e5f601234568';
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** RFC 5869 by hand, from the decision's labels: the derivation is the contract a rotation relies on. */
const derived = (base64Key: string, info: string, length: number): Buffer =>
  Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(base64Key, 'base64'),
      Buffer.from('too-fresh-to-waste/mfa-secrets/v1', 'utf8'),
      info,
      length,
    ),
  );

describe('MfaSecretVault', () => {
  describe('TOTP secrets', () => {
    it('seals as enc:v1:<keyId>:<iv>:<tag>:<ciphertext>, never containing the secret', () => {
      const vault = new MfaSecretVault(newKey());
      const sealed = vault.sealTotpSecret(SECRET, USER);

      const parts = sealed.split(':');
      expect(parts.slice(0, 3)).toEqual(['enc', 'v1', vault.currentKeyId]);
      expect(parts).toHaveLength(6);
      expect(Buffer.from(parts[3] as string, 'base64url')).toHaveLength(12);
      expect(Buffer.from(parts[4] as string, 'base64url')).toHaveLength(16);
      expect(Buffer.from(parts[5] as string, 'base64url')).toHaveLength(SECRET.length);
      expect(sealed).not.toContain(SECRET);
      expect(isSealedTotpSecret(sealed)).toBe(true);
    });

    it('opens what it sealed, for the same account', () => {
      const vault = new MfaSecretVault(newKey());
      expect(vault.openTotpSecret(vault.sealTotpSecret(SECRET, USER), USER)).toEqual({
        ok: true,
        secret: SECRET,
      });
    });

    it('draws a fresh IV per write: the same secret never seals the same way twice', () => {
      const vault = new MfaSecretVault(newKey());
      const a = vault.sealTotpSecret(SECRET, USER);
      const b = vault.sealTotpSecret(SECRET, USER);
      expect(a.split(':')[3]).not.toBe(b.split(':')[3]);
      expect(a).not.toBe(b);
    });

    it('uses the derived AES-256-GCM key and the user id as AAD (decryptable by the spec alone)', () => {
      const key = newKey();
      const sealed = new MfaSecretVault(key).sealTotpSecret(SECRET, USER);
      const [, , , iv, tag, ciphertext] = sealed.split(':') as string[];
      const decipher = createDecipheriv(
        'aes-256-gcm',
        derived(key, 'aes-256-gcm/totp-secret', 32),
        Buffer.from(iv as string, 'base64url'),
      );
      decipher.setAAD(Buffer.from(USER, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag as string, 'base64url'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(ciphertext as string, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      expect(plain).toBe(SECRET);
    });

    it('refuses a ciphertext copied to another account', () => {
      const vault = new MfaSecretVault(newKey());
      expect(vault.openTotpSecret(vault.sealTotpSecret(SECRET, USER), OTHER_USER)).toEqual({
        ok: false,
        reason: 'unreadable',
      });
    });

    it.each([
      ['a changed ciphertext byte', 5],
      ['a changed tag byte', 4],
      ['a changed IV byte', 3],
    ])('refuses %s', (_label, index) => {
      const vault = new MfaSecretVault(newKey());
      const parts = vault.sealTotpSecret(SECRET, USER).split(':');
      const bytes = Buffer.from(parts[index] as string, 'base64url');
      bytes[0] = (bytes[0] as number) ^ 1;
      parts[index] = bytes.toString('base64url');
      expect(vault.openTotpSecret(parts.join(':'), USER)).toEqual({
        ok: false,
        reason: 'unreadable',
      });
    });

    it.each([
      ['a missing part', (s: string) => s.split(':').slice(0, 5).join(':')],
      ['a short IV', (s: string) => s.replace(/^((?:[^:]+:){3})[^:]+/, '$1AAAA')],
      ['a short tag', (s: string) => s.replace(/^((?:[^:]+:){4})[^:]+/, '$1AAAA')],
      ['another version', (s: string) => s.replace('enc:v1:', 'enc:v2:')],
      [
        'a key id that is not hex',
        (s: string) => s.replace(/^enc:v1:[0-9a-f]{12}/, 'enc:v1:zzzzzzzzzzzz'),
      ],
      ['an extra part', (s: string) => `${s}:AAAA`],
      ['a valid value after a prefix', (s: string) => `enc:x${s}`],
      [
        'a tag cut to 12 bytes',
        (s: string) => {
          const parts = s.split(':');
          parts[4] = Buffer.from(parts[4] as string, 'base64url')
            .subarray(0, 12)
            .toString('base64url');
          return parts.join(':');
        },
      ],
    ])('reads %s as unreadable, never as a secret', (_label, change) => {
      const vault = new MfaSecretVault(newKey());
      expect(vault.openTotpSecret(change(vault.sealTotpSecret(SECRET, USER)), USER)).toEqual({
        ok: false,
        reason: 'unreadable',
      });
    });

    it('reads a plaintext secret (written before encryption) as it is', () => {
      const vault = new MfaSecretVault(newKey());
      expect(isSealedTotpSecret(SECRET)).toBe(false);
      expect(vault.openTotpSecret(SECRET, USER)).toEqual({ ok: true, secret: SECRET });
    });

    it('says unknown-key for a value sealed under a key that is not configured', () => {
      const sealed = new MfaSecretVault(newKey()).sealTotpSecret(SECRET, USER);
      expect(new MfaSecretVault(newKey()).openTotpSecret(sealed, USER)).toEqual({
        ok: false,
        reason: 'unknown-key',
      });
    });
  });

  describe('rotation', () => {
    it('reads values sealed and peppered under the previous key, and writes under the current one', () => {
      const oldKey = newKey();
      const before = new MfaSecretVault(oldKey);
      const sealed = before.sealTotpSecret(SECRET, USER);
      const peppered = before.pepperCode('ABCD2345');

      const after = new MfaSecretVault(newKey(), oldKey);
      expect(after.currentKeyId).not.toBe(before.currentKeyId);
      expect(after.openTotpSecret(sealed, USER)).toEqual({ ok: true, secret: SECRET });
      expect(after.findCode('ABCD2345', [peppered])).toBe(peppered);
      expect(after.sealTotpSecret(SECRET, USER).split(':')[2]).toBe(after.currentKeyId);
      expect(after.pepperCode('ABCD2345').split(':')[0]).toBe(after.currentKeyId);
    });

    it('a previous key equal to the current one changes nothing', () => {
      const key = newKey();
      const vault = new MfaSecretVault(key, key);
      expect(vault.currentKeyId).toBe(new MfaSecretVault(key).currentKeyId);
      expect(vault.openTotpSecret(vault.sealTotpSecret(SECRET, USER), USER)).toEqual({
        ok: true,
        secret: SECRET,
      });
    });

    it('the key id is the HKDF fingerprint: the same key always names itself the same way', () => {
      const key = newKey();
      expect(new MfaSecretVault(key).currentKeyId).toBe(derived(key, 'key-id', 6).toString('hex'));
      expect(new MfaSecretVault(key).currentKeyId).toMatch(/^[0-9a-f]{12}$/);
    });
  });

  describe('backup codes', () => {
    it('peppers as <keyId>:HMAC-SHA256(pepper, SHA-256 of the code), never the bare hash', () => {
      const key = newKey();
      const vault = new MfaSecretVault(key);
      const stored = vault.pepperCode('ABCD2345');
      const expected = createHmac('sha256', derived(key, 'hmac-sha256/backup-code', 32))
        .update(sha256('ABCD2345'))
        .digest('hex');
      expect(stored).toBe(`${vault.currentKeyId}:${expected}`);
      expect(stored).not.toContain(sha256('ABCD2345'));
      expect(isBareCodeHash(stored)).toBe(false);
    });

    it('wraps a stored bare hash into what pepperCode writes for the same code', () => {
      const vault = new MfaSecretVault(newKey());
      expect(vault.wrapCodeHash(sha256Hex('ABCD2345'))).toBe(vault.pepperCode('ABCD2345'));
    });

    it('finds the stored entry a code matches, exactly as stored', () => {
      const vault = new MfaSecretVault(newKey());
      const stored = ['ABCD2345', 'EFGH6789'].map(code => vault.pepperCode(code));
      expect(vault.findCode('EFGH6789', stored)).toBe(stored[1]);
      expect(vault.findCode('ZZZZ9999', stored)).toBeNull();
    });

    it('an entry with anything before or after it matches nothing', () => {
      const vault = new MfaSecretVault(newKey());
      const stored = vault.pepperCode('ABCD2345');
      const bare = sha256('ABCD2345');
      expect(vault.findCode('ABCD2345', [`x${stored}`, `${stored}0`])).toBeNull();
      expect(isBareCodeHash(`${bare}0`)).toBe(false);
      expect(isBareCodeHash(`0${bare}`)).toBe(false);
    });

    it('finds a bare SHA-256 hash from before the pepper', () => {
      const vault = new MfaSecretVault(newKey());
      const bare = sha256('ABCD2345');
      expect(isBareCodeHash(bare)).toBe(true);
      expect(vault.findCode('ABCD2345', [vault.pepperCode('EFGH6789'), bare])).toBe(bare);
      expect(vault.findCode('EFGH6789', [bare])).toBeNull();
    });

    it('matches nothing under a key that is not configured', () => {
      const stored = new MfaSecretVault(newKey()).pepperCode('ABCD2345');
      expect(new MfaSecretVault(newKey()).findCode('ABCD2345', [stored])).toBeNull();
    });

    it.each([
      ['an empty list', []],
      ['a malformed entry', ['not-a-hash']],
      ['a wrapped entry with a short digest', ['0123456789ab:abcd']],
      ['a value that is not a string', [42 as unknown as string]],
    ])('matches nothing in %s', (_label, stored: string[]) => {
      expect(new MfaSecretVault(newKey()).findCode('ABCD2345', stored)).toBeNull();
    });
  });

  describe('keys', () => {
    it.each([
      ['16 bytes', randomBytes(16).toString('base64')],
      ['33 bytes', randomBytes(33).toString('base64')],
      ['hex', randomBytes(32).toString('hex')],
      ['empty', ''],
      ['a valid key with padding added', `${newKey()}=`],
      ['a valid key with text after it', `${newKey()}AAAA`],
    ])('refuses %s, naming the variable and not the value', (_label, value) => {
      expect(describeMfaKeyDefect(value)).toMatch(/must be 32 random bytes in base64/);
      expect(() => new MfaSecretVault(value)).toThrow(
        /^MFA_ENCRYPTION_KEY must be 32 random bytes/,
      );
      expect(() => new MfaSecretVault(newKey(), value)).toThrow(
        /^MFA_ENCRYPTION_KEY_PREVIOUS must be 32 random bytes/,
      );
    });

    it('the development key is a valid key, and stays the same one (data written in development keeps reading)', () => {
      expect(describeMfaKeyDefect(MFA_DEVELOPMENT_KEY)).toBeNull();
      expect(new MfaSecretVault(MFA_DEVELOPMENT_KEY).currentKeyId).toBe('4afc7fc09d83');
    });
  });
});

describe('mfaVaultFromEnv', () => {
  const env =
    (values: Record<string, string | undefined>) =>
    (name: string): string | undefined =>
      values[name];

  it('uses MFA_ENCRYPTION_KEY, and MFA_ENCRYPTION_KEY_PREVIOUS to read', () => {
    const current = newKey();
    const previous = newKey();
    const sealedBefore = new MfaSecretVault(previous).sealTotpSecret(SECRET, USER);
    const vault = mfaVaultFromEnv(
      env({ MFA_ENCRYPTION_KEY: ` ${current} `, MFA_ENCRYPTION_KEY_PREVIOUS: previous }),
      { allowDevelopmentKey: false },
    );
    expect(vault.currentKeyId).toBe(new MfaSecretVault(current).currentKeyId);
    expect(vault.openTotpSecret(sealedBefore, USER)).toEqual({ ok: true, secret: SECRET });
  });

  it('an empty previous key is no previous key', () => {
    const current = newKey();
    expect(() =>
      mfaVaultFromEnv(env({ MFA_ENCRYPTION_KEY: current, MFA_ENCRYPTION_KEY_PREVIOUS: '' }), {
        allowDevelopmentKey: false,
      }),
    ).not.toThrow();
  });

  it.each([undefined, '', '   '])(
    'without a key (%p) and without the development fallback: fails, naming the variable',
    value => {
      expect(() =>
        mfaVaultFromEnv(env({ MFA_ENCRYPTION_KEY: value }), { allowDevelopmentKey: false }),
      ).toThrow(/^MFA_ENCRYPTION_KEY is not set/);
    },
  );

  it('without a key where allowed: the public development key', () => {
    const vault = mfaVaultFromEnv(env({}), { allowDevelopmentKey: true });
    expect(vault.currentKeyId).toBe(new MfaSecretVault(MFA_DEVELOPMENT_KEY).currentKeyId);
  });

  it('a key that is set always wins over the development key', () => {
    const current = newKey();
    const vault = mfaVaultFromEnv(env({ MFA_ENCRYPTION_KEY: current }), {
      allowDevelopmentKey: true,
    });
    expect(vault.currentKeyId).toBe(new MfaSecretVault(current).currentKeyId);
  });
});

describe('allowsMfaDevelopmentKey', () => {
  it.each([
    ['development', true],
    ['test', true],
    // Joi defaults NODE_ENV to development; unset here means it was never validated.
    [undefined, false],
    ['', false],
    ['production', false],
    ['staging', false],
    ['Production', false],
  ])('%p -> %p', (nodeEnv, allowed) => {
    expect(allowsMfaDevelopmentKey(nodeEnv)).toBe(allowed);
  });
});

describe('empty secrets', () => {
  it('an empty plaintext secret reads as unreadable, never as a key (otpauth takes an empty key)', () => {
    expect(new MfaSecretVault(newKey()).openTotpSecret('', USER)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('a sealed empty secret reads as unreadable', () => {
    const vault = new MfaSecretVault(newKey());
    expect(vault.openTotpSecret(vault.sealTotpSecret('', USER), USER)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });
});

describe('resealTotpSecret (the release-step conversion)', () => {
  const current = newKey();
  const previous = newKey();
  const vault = new MfaSecretVault(current, previous);

  it('seals a plaintext secret under the current key, for its account', () => {
    const resealed = vault.resealTotpSecret(SECRET, USER);
    expect(resealed?.split(':')[2]).toBe(vault.currentKeyId);
    expect(vault.openTotpSecret(String(resealed), USER)).toEqual({ ok: true, secret: SECRET });
  });

  it('re-seals a secret sealed under the previous key under the current one', () => {
    const before = new MfaSecretVault(previous).sealTotpSecret(SECRET, USER);
    const resealed = vault.resealTotpSecret(before, USER);
    expect(resealed?.split(':')[2]).toBe(vault.currentKeyId);
    expect(new MfaSecretVault(current).openTotpSecret(String(resealed), USER)).toEqual({
      ok: true,
      secret: SECRET,
    });
  });

  it.each([
    ['already under the current key', () => vault.sealTotpSecret(SECRET, USER)],
    ['under a key not configured', () => new MfaSecretVault(newKey()).sealTotpSecret(SECRET, USER)],
    ['sealed for another account', () => vault.sealTotpSecret(SECRET, OTHER_USER)],
    ['in an unknown enc format', () => 'enc:v9:whatever'],
    ['empty', () => ''],
    ['sealed empty', () => vault.sealTotpSecret('', USER)],
  ])('leaves a secret %s as it is (null)', (_label, stored) => {
    expect(vault.resealTotpSecret(stored(), USER)).toBeNull();
  });
});

describe('codes: readable and upgraded', () => {
  const previous = newKey();
  const vault = new MfaSecretVault(newKey(), previous);

  it.each([
    ['a bare SHA-256', sha256('ABCD2345'), true],
    ['peppered under the current key', vault.pepperCode('ABCD2345'), true],
    ['peppered under the previous key', new MfaSecretVault(previous).pepperCode('ABCD2345'), true],
    ['peppered under a key not configured', new MfaSecretVault(newKey()).pepperCode('A'), false],
    ['malformed', 'not-a-hash', false],
    ['not a string', 42, false],
  ])('isReadableCode: %s -> %p', (_label, entry, readable) => {
    expect(vault.isReadableCode(entry)).toBe(readable);
  });

  it('upgradeCodeHash wraps a bare hash and leaves every other entry as it is', () => {
    const old = new MfaSecretVault(previous).pepperCode('ABCD2345');
    expect(vault.upgradeCodeHash(sha256('ABCD2345'))).toBe(vault.pepperCode('ABCD2345'));
    expect(vault.upgradeCodeHash(old)).toBe(old);
    expect(vault.upgradeCodeHash('not-a-hash')).toBe('not-a-hash');
  });

  it('provides the current and the previous key, nothing else', () => {
    expect(vault.provides(vault.currentKeyId)).toBe(true);
    expect(vault.provides(new MfaSecretVault(previous).currentKeyId)).toBe(true);
    expect(vault.provides(new MfaSecretVault(newKey()).currentKeyId)).toBe(false);
  });
});

describe('storedSecretForm / storedCodeForm (what the key guard counts)', () => {
  const vault = new MfaSecretVault(newKey());

  it.each([
    ['a plaintext secret', SECRET, { form: 'legacy' }],
    [
      'a sealed secret',
      vault.sealTotpSecret(SECRET, USER),
      { form: 'sealed', keyId: vault.currentKeyId },
    ],
    ['an unknown enc format', 'enc:v9:x', { form: 'unreadable' }],
    ['an empty value', '', { form: 'none' }],
    ['a value that is not a string', null, { form: 'none' }],
  ])('secret: %s', (_label, value, form) => {
    expect(storedSecretForm(value)).toEqual(form);
  });

  it.each([
    ['a bare hash', sha256('A'), { form: 'legacy' }],
    ['a peppered code', vault.pepperCode('A'), { form: 'sealed', keyId: vault.currentKeyId }],
    ['a malformed entry', 'not-a-hash', { form: 'unreadable' }],
    ['a value that is not a string', 7, { form: 'none' }],
  ])('code: %s', (_label, value, form) => {
    expect(storedCodeForm(value)).toEqual(form);
  });
});

describe('parseMfaSecretsAtRest (MFA_SECRETS_AT_REST)', () => {
  it.each([
    [undefined, false],
    [null, false],
    ['', false],
    ['false', false],
    ['FALSE', false],
    [false, false],
    ['true', true],
    [' True ', true],
    [true, true],
  ])('%p -> %p', (raw, on) => {
    expect(parseMfaSecretsAtRest(raw)).toBe(on);
  });

  it.each(['1', 'yes', 'on', 'tru', 1])('refuses %p, naming the variable', raw => {
    expect(() => parseMfaSecretsAtRest(raw)).toThrow(
      /^MFA_SECRETS_AT_REST must be "true" or "false"/,
    );
  });
});
