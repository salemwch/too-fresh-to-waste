/**
 * Two-step secrets at rest: the one module that encrypts, decrypts, peppers
 * and checks them (`.claude/work/merchant-signup-followups.md`, R1, owner
 * 2026-11-10). Everything that reads or writes `mfaSettings.totpSecret`,
 * `pendingTotpSecret`, `methods[].secret` or `backupCodes` goes through it: MfaService at run time, the release step
 * (database/release-steps/mfa-secrets-at-rest.ts) for the data stored before.
 *
 * Keys. One env secret, `MFA_ENCRYPTION_KEY` (32 random bytes, base64), and
 * optionally `MFA_ENCRYPTION_KEY_PREVIOUS` while a rotation is under way. From
 * each, HKDF-SHA256 (RFC 5869) derives three values: an AES-256-GCM key, an
 * HMAC-SHA256 pepper and a short fingerprint (the key id) that every stored
 * value carries, so a value written under the previous key still reads after
 * the key changes. New values are always written under the current key.
 *
 * TOTP secrets: AES-256-GCM, a fresh 96-bit IV per write (NIST SP 800-38D
 * section 8.2), the user id as additional authenticated data, so a ciphertext
 * copied to another account does not decrypt. Stored as
 * `enc:v1:<keyId>:<iv>:<tag>:<ciphertext>` (base64url parts).
 *
 * Backup codes: HMAC-SHA256 with the pepper over the
 * SHA-256 (hex) of the code, stored as `<keyId>:<hex>`. The release step wraps
 * the SHA-256 hashes stored before the same way, so no code is lost.
 *
 * What is written: sealed and peppered only while `MFA_SECRETS_AT_REST` is on
 * AND the reader marker (`MFA_READER_MARKER`, database/release-markers.ts) is
 * armed, i.e. a release step ran after a version that reads both forms had
 * booted; otherwise the legacy form (a plaintext secret, a bare SHA-256 code
 * hash, which the version before this one reads). Both forms always read.
 *
 * Node `crypto` only. Nothing here logs; no secret, code or key leaves it.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

const MFA_ENCRYPTION_KEY_ENV = 'MFA_ENCRYPTION_KEY';
const MFA_ENCRYPTION_KEY_PREVIOUS_ENV = 'MFA_ENCRYPTION_KEY_PREVIOUS';

/** A key is 32 random bytes in standard base64: `openssl rand -base64 32`. */
const MFA_KEY_BYTES = 32;
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

/**
 * The key development and test use when `MFA_ENCRYPTION_KEY` is unset. It is
 * public (derived from a fixed label, so no key literal sits in the
 * repository). Outside development and test it is refused, unset or set
 * explicitly, by env.validation.ts and by `mfaVaultFromEnv` (MfaService);
 * the release step refuses it everywhere.
 */
export const MFA_DEVELOPMENT_KEY = createHash('sha256')
  .update('too-fresh-to-waste/mfa/development-and-test-only')
  .digest('base64');

const HKDF_SALT = Buffer.from('too-fresh-to-waste/mfa-secrets/v1', 'utf8');
const INFO_ENCRYPTION = 'aes-256-gcm/totp-secret';
const INFO_PEPPER = 'hmac-sha256/backup-code';
const INFO_KEY_ID = 'key-id';
/** 6 bytes, 12 hex characters: enough to tell two keys apart, nothing about either. */
const KEY_ID_BYTES = 6;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * The reader marker (database/release-markers.ts) of this format: recorded by
 * MfaService at boot, armed by the release step on the deploy after. Sealed
 * and peppered values are written only once it is armed.
 */
export const MFA_READER_MARKER = 'mfa-secrets-at-rest';

/** Any `enc:` value is a sealed one (base32 never holds a colon): an unknown version is unreadable, never plaintext. */
const SEALED_PREFIX = 'enc:';
const MFA_SECRETS_AT_REST_ENV = 'MFA_SECRETS_AT_REST';
const SEALED = /^enc:v1:([0-9a-f]{12}):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;
const WRAPPED_HASH = /^([0-9a-f]{12}):([0-9a-f]{64})$/;
const BARE_HASH = /^[0-9a-f]{64}$/;

/** The SHA-256 (hex) of a code: what was stored before the pepper, and what the pepper wraps. */
export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * Why a key value is unfit, or null when it is a 32-byte base64 key. Never
 * echoes the value (env validation errors are logged at startup).
 */
export function describeMfaKeyDefect(value: string): string | null {
  if (!BASE64_32_BYTES.test(value) || Buffer.from(value, 'base64').length !== MFA_KEY_BYTES) {
    return 'must be 32 random bytes in base64 (44 characters ending in "="): generate one with `openssl rand -base64 32`';
  }
  return null;
}

interface DerivedKey {
  id: string;
  encryption: Buffer;
  pepper: Buffer;
}

function derive(base64Key: string, name: string): DerivedKey {
  const defect = describeMfaKeyDefect(base64Key);
  if (defect !== null) {
    throw new Error(`${name} ${defect}`);
  }
  const ikm = Buffer.from(base64Key, 'base64');
  const expand = (info: string, length: number): Buffer =>
    Buffer.from(hkdfSync('sha256', ikm, HKDF_SALT, info, length));
  return {
    id: expand(INFO_KEY_ID, KEY_ID_BYTES).toString('hex'),
    encryption: expand(INFO_ENCRYPTION, 32),
    pepper: expand(INFO_PEPPER, 32),
  };
}

/** A stored TOTP secret read back: the secret, or why it could not be. */
export type MfaSecretRead =
  { ok: true; secret: string } | { ok: false; reason: 'unknown-key' | 'unreadable' };

/** A stored TOTP secret in the `enc:` format (any version): never read as plaintext. */
export function isSealedTotpSecret(stored: string): boolean {
  return stored.startsWith(SEALED_PREFIX);
}

/** A backup-code hash stored before the pepper: a bare SHA-256. */
export function isBareCodeHash(stored: string): boolean {
  return BARE_HASH.test(stored);
}

/**
 * The form of one stored value, as the release step counts it: `legacy`
 * (plaintext secret, bare code hash), `sealed` under a key id, `unreadable`
 * (no format this code knows), or `none` (empty, or not a string).
 */
export type StoredForm =
  | { form: 'legacy' }
  | { form: 'sealed'; keyId: string }
  | { form: 'unreadable' }
  | { form: 'none' };

/** The form of a stored TOTP secret (`totpSecret`, `pendingTotpSecret`, `methods[].secret`). */
export function storedSecretForm(value: unknown): StoredForm {
  if (typeof value !== 'string' || value === '') {
    return { form: 'none' };
  }
  if (!isSealedTotpSecret(value)) {
    return { form: 'legacy' };
  }
  const parts = SEALED.exec(value);
  return parts === null ? { form: 'unreadable' } : { form: 'sealed', keyId: parts[1] as string };
}

/** The form of a stored backup-code entry. */
export function storedCodeForm(value: unknown): StoredForm {
  if (typeof value !== 'string') {
    return { form: 'none' };
  }
  if (isBareCodeHash(value)) {
    return { form: 'legacy' };
  }
  const parts = WRAPPED_HASH.exec(value);
  return parts === null ? { form: 'unreadable' } : { form: 'sealed', keyId: parts[1] as string };
}

/**
 * `MFA_SECRETS_AT_REST`: true only for `true` / "true" (any case), false for
 * unset, empty, `false` / "false". Anything else throws, naming the variable:
 * a typo must neither leave secrets in plaintext silently nor turn sealing on.
 * The app reads it after Joi (a boolean); the release step from process.env.
 */
export function parseMfaSecretsAtRest(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === false) {
    return false;
  }
  if (raw === true) {
    return true;
  }
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : null;
  if (value === '' || value === 'false') {
    return false;
  }
  if (value === 'true') {
    return true;
  }
  throw new Error(`${MFA_SECRETS_AT_REST_ENV} must be "true" or "false"`);
}

/** Whether new values are sealed and peppered, from an env reader (ConfigService.get, process.env). */
export function mfaSecretsAtRestFromEnv(read: (name: string) => unknown): boolean {
  return parseMfaSecretsAtRest(read(MFA_SECRETS_AT_REST_ENV));
}

const equalHex = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export class MfaSecretVault {
  private readonly current: DerivedKey;
  private readonly byId: ReadonlyMap<string, DerivedKey>;

  /**
   * `current` encrypts and peppers everything new; `previous` (during a
   * rotation) only reads. Throws, naming the variable, when a key is not 32
   * bytes of base64.
   */
  constructor(current: string, previous?: string) {
    this.current = derive(current, MFA_ENCRYPTION_KEY_ENV);
    const keys = new Map<string, DerivedKey>([[this.current.id, this.current]]);
    if (previous !== undefined) {
      // A previous key equal to the current one derives the same entry.
      const old = derive(previous, MFA_ENCRYPTION_KEY_PREVIOUS_ENV);
      keys.set(old.id, old);
    }
    this.byId = keys;
  }

  /** The fingerprint of the current key: what every new value carries. */
  get currentKeyId(): string {
    return this.current.id;
  }

  /** Whether a stored key id is the current or the previous key. */
  provides(keyId: string): boolean {
    return this.byId.has(keyId);
  }

  /** Encrypts a base32 TOTP secret for one account (its id is the AAD). */
  sealTotpSecret(secret: string, userId: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.current.encryption, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(userId, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      'enc',
      'v1',
      this.current.id,
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':');
  }

  /**
   * A stored TOTP secret as the authenticator app knows it. A plaintext one
   * (written before encryption) reads as it is. A sealed one decrypts under
   * the key its id names, for the account it was sealed for: another
   * account's ciphertext, a changed byte, or an unknown format is
   * `unreadable`; a key that is no longer configured is `unknown-key`.
   */
  openTotpSecret(stored: string, userId: string): MfaSecretRead {
    // An empty secret is no secret: otpauth would take it as an empty key
    // and accept that key's codes.
    if (stored === '') {
      return { ok: false, reason: 'unreadable' };
    }
    if (!isSealedTotpSecret(stored)) {
      return { ok: true, secret: stored };
    }
    const parts = SEALED.exec(stored);
    if (parts === null) {
      return { ok: false, reason: 'unreadable' };
    }
    const [, keyId, iv, tag, ciphertext] = parts as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const key = this.byId.get(keyId);
    if (key === undefined) {
      return { ok: false, reason: 'unknown-key' };
    }
    try {
      // authTagLength: a tag cut short is refused (GCM would otherwise accept
      // 4 to 16 bytes). A changed IV, tag or ciphertext fails authentication.
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key.encryption,
        Buffer.from(iv, 'base64url'),
        { authTagLength: TAG_BYTES },
      );
      decipher.setAAD(Buffer.from(userId, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const secret = Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      // An empty secret never gets here: sealing '' leaves an empty ciphertext
      // part, which SEALED does not match (unreadable above).
      return { ok: true, secret };
    } catch {
      // Another account's value, a changed byte, a short tag or an empty IV.
      return { ok: false, reason: 'unreadable' };
    }
  }

  /**
   * The release step's conversion of one stored secret: sealed under the
   * current key, from plaintext or from a configured previous key. Null when
   * there is nothing to do or nothing safe to do: already under the current
   * key, empty, unreadable (another account's, changed, unknown format) or
   * under a key that is not configured (the key guard refuses that first).
   */
  resealTotpSecret(stored: string, userId: string): string | null {
    const form = storedSecretForm(stored);
    if (form.form === 'sealed' && form.keyId === this.current.id) {
      return null;
    }
    if (form.form !== 'sealed' && form.form !== 'legacy') {
      return null;
    }
    const read = this.openTotpSecret(stored, userId);
    return read.ok ? this.sealTotpSecret(read.secret, userId) : null;
  }

  /** The stored form of a new backup code. */
  pepperCode(code: string): string {
    return this.wrapCodeHash(sha256Hex(code));
  }

  /**
   * Wraps a bare SHA-256 code hash (hex) under the current key: what the
   * release step does to the hashes stored before the pepper.
   */
  wrapCodeHash(codeSha256Hex: string): string {
    return `${this.current.id}:${this.hmac(this.current, codeSha256Hex)}`;
  }

  /**
   * A stored code entry upgraded as the release step does it: a bare SHA-256
   * wrapped under the current key; any other entry as it is (an HMAC cannot
   * be re-keyed without the code).
   */
  upgradeCodeHash(entry: string): string {
    return isBareCodeHash(entry) ? this.wrapCodeHash(entry) : entry;
  }

  /** Whether a stored code entry can still match a code: bare, or under a configured key. */
  isReadableCode(entry: unknown): boolean {
    const form = storedCodeForm(entry);
    return form.form === 'legacy' || (form.form === 'sealed' && this.byId.has(form.keyId));
  }

  /**
   * The stored entry `code` matches, exactly as stored (so it can be spent by
   * value), or null. Reads entries under the current or the previous key, and
   * bare SHA-256 hashes from before the pepper; an entry under a key that is
   * no longer configured matches nothing.
   */
  findCode(code: string, stored: readonly string[]): string | null {
    const digest = sha256Hex(code);
    // Read defensively: a stored entry that is not a string matches neither pattern.
    for (const entry of stored) {
      if (isBareCodeHash(entry)) {
        if (equalHex(entry, digest)) {
          return entry;
        }
        continue;
      }
      const parts = WRAPPED_HASH.exec(entry);
      const key = parts === null ? undefined : this.byId.get(parts[1] as string);
      if (
        parts !== null &&
        key !== undefined &&
        equalHex(parts[2] as string, this.hmac(key, digest))
      ) {
        return entry;
      }
    }
    return null;
  }

  private hmac(key: DerivedKey, codeSha256Hex: string): string {
    return createHmac('sha256', key.pepper).update(codeSha256Hex, 'utf8').digest('hex');
  }
}

/**
 * The vault from the environment (`read` is ConfigService.get at run time,
 * `process.env` in the release step). Without `MFA_ENCRYPTION_KEY`: the public
 * development key when `allowDevelopmentKey` (development and test only),
 * otherwise an error naming the variable. Without `allowDevelopmentKey`, a
 * `MFA_ENCRYPTION_KEY` set to the development key is refused too.
 */
export function mfaVaultFromEnv(
  read: (name: string) => string | undefined,
  options: { allowDevelopmentKey: boolean },
): MfaSecretVault {
  const set = (name: string): string | undefined => {
    const value = read(name)?.trim();
    return value === '' ? undefined : value;
  };
  const current = set(MFA_ENCRYPTION_KEY_ENV);
  const previous = set(MFA_ENCRYPTION_KEY_PREVIOUS_ENV);
  if (current === undefined) {
    if (!options.allowDevelopmentKey) {
      throw new Error(
        `${MFA_ENCRYPTION_KEY_ENV} is not set: two-step secrets cannot be encrypted. Set it (openssl rand -base64 32) and run again.`,
      );
    }
    return new MfaSecretVault(MFA_DEVELOPMENT_KEY, previous);
  }
  if (current === MFA_DEVELOPMENT_KEY && !options.allowDevelopmentKey) {
    // Public: anything sealed under it is as good as plaintext.
    throw new Error(
      `${MFA_ENCRYPTION_KEY_ENV} is the public development key: generate one with \`openssl rand -base64 32\``,
    );
  }
  return new MfaSecretVault(current, previous);
}

/**
 * Whether a NODE_ENV may fall back to the development key: development and
 * test only. Unset is not development here: Joi defaults it, so an unset value
 * means it was never validated.
 */
export function allowsMfaDevelopmentKey(nodeEnv: string | undefined): boolean {
  return nodeEnv === 'development' || nodeEnv === 'test';
}
