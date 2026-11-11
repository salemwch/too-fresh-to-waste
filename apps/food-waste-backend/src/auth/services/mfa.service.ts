import { randomBytes, randomInt } from 'crypto';

import { MFA_BACKUP_CODE_LENGTH, isMfaBackupCode } from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { Secret, TOTP } from 'otpauth';
import * as qrcode from 'qrcode';

import { PRODUCT_NAME } from '../../common/constants/product.constant';
import { appError } from '../../common/errors';
import { recordReaderBoot } from '../../database/release-markers';
import type { MfaAccount } from '../../users/user.service';
import { UsersService } from '../../users/user.service';
import {
  MFA_READER_MARKER,
  allowsMfaDevelopmentKey,
  isBareCodeHash,
  mfaSecretsAtRestFromEnv,
  mfaVaultFromEnv,
  sha256Hex,
  type MfaSecretVault,
} from '../utils/mfa-secret-vault';
import { verifyUserPassword } from '../utils/password-hash';

import { TokenService } from './token.service';

/** The name the authenticator app shows above the code. */
export const MFA_ISSUER = PRODUCT_NAME;

/** A setup is confirmed within ten minutes of starting, or started again. */
export const MFA_SETUP_TTL_MS = 10 * 60 * 1000;

/**
 * How recent a sign-in must be for an account without a password to start a
 * setup: the sign-in time its session's refresh token carries (authTime) is
 * less than ten minutes ago.
 */
export const MFA_RECENT_SIGN_IN_MS = 10 * 60 * 1000;

export const MFA_BACKUP_CODES_COUNT = 10;

/** 20 bytes: the 160-bit shared secret RFC 4226 section 4 recommends. */
const TOTP_SECRET_BYTES = 20;
/**
 * One 30-second step either side of now: RFC 6238 section 5.2 recommends at
 * most one step of network delay (speakeasy, before 2026-11-10, allowed two).
 */
export const TOTP_WINDOW = 1;
/** The characters `MFA_BACKUP_CODE_PATTERN` takes. */
const BACKUP_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, no padding: what authenticator apps take as the key. */
export function toBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET.charAt((value << (5 - bits)) & 31);
  }
  return out;
}

/**
 * The otpauth URL the authenticator app scans: the label as speakeasy wrote it
 * ("Too Fresh To Waste:<email>", encoded as one path segment), the issuer, and
 * RFC 6238's defaults said explicitly (SHA-1, 6 digits, 30 seconds).
 */
export function otpauthUrlFor(secret: string, email: string): string {
  return new TOTP({
    issuer: MFA_ISSUER,
    label: `${MFA_ISSUER}:${email}`,
    issuerInLabel: false,
    secret: Secret.fromBase32(secret),
  }).toString();
}

/**
 * Whether `code` is the six-digit code of a base32 `secret` (SHA-1, 30-second
 * steps) within one step of `now`. A secret that is not base32, or decodes to
 * no bytes (empty, or padding only: otpauth takes that as an empty key and
 * accepts its codes), matches nothing.
 */
export function totpMatches(secret: string, code: string, now: number = Date.now()): boolean {
  let key: Secret;
  try {
    key = Secret.fromBase32(secret);
  } catch {
    return false;
  }
  if (key.bytes.length === 0) {
    return false;
  }
  return TOTP.validate({ token: code, secret: key, timestamp: now, window: TOTP_WINDOW }) !== null;
}

type MfaSettingsRead = NonNullable<MfaAccount['mfaSettings']>;

/**
 * The TOTP secret two-step checks codes against, as stored (sealed, or
 * plaintext from before encryption; MfaSecretVault opens it): `totpSecret`,
 * or, for an account turned on by the flow before 2026-11 (which wrote no
 * `totpSecret`), the secret of its active TOTP method. Null when there is
 * none. The one place every code check, and status, reads it from.
 */
export function totpSecretOf(settings: MfaSettingsRead | null | undefined): string | null {
  if (typeof settings?.totpSecret === 'string' && settings.totpSecret !== '') {
    return settings.totpSecret;
  }
  const legacy = settings?.methods?.find(
    method =>
      method.type === 'totp' &&
      method.isActive === true &&
      typeof method.secret === 'string' &&
      method.secret !== '',
  );
  return legacy?.secret ?? null;
}

/**
 * Two-step is on: what the sign-in gate (MfaChallengeService.challengeFor)
 * reads, so status, setup and the settings routes agree with sign-in.
 */
function isMfaOn(settings: MfaSettingsRead | null | undefined): boolean {
  return settings?.isEnabled === true;
}

export interface MfaSetupResult {
  /** The otpauth URL as a PNG data URL, for the authenticator app to scan. */
  qrCode: string;
  otpauthUrl: string;
  /** The secret in base32, for typing it in by hand. */
  manualEntryKey: string;
}

export interface MfaStatusResult {
  isEnabled: boolean;
  backupCodesRemaining: number;
}

/**
 * A code checked against an account, nothing spent yet: whether it is right,
 * and, for a right backup code, its entry exactly as stored (spent by value by
 * `spendBackupCode` only when the action it proves goes ahead).
 */
export interface MfaCodeCheck {
  isValid: boolean;
  backupCodeHash: string | null;
}

/** A first code checked against the pending setup: the pending secret it proves, as stored. */
export interface MfaSetupCodeCheck {
  isValid: boolean;
  secret: string;
}

/**
 * Two-step verification (TOTP) of one account: turning it on and off, the
 * backup codes, and the code check itself.
 *
 * The per-account failure limit and the used-code mark are not here: every
 * code a user types goes through `MfaChallengeService` (`verifyAccountCode`,
 * `confirmSetup`), which calls the checks below and then the action. A check
 * spends nothing; a backup code is spent with `spendBackupCode` right before
 * the action and put back if the action fails. Errors carry their own codes
 * (no catch-all), and no secret, code or QR is ever logged.
 *
 * At rest (R1, owner 2026-11-10; "R1 deploy, reversed"; E2): every secret
 * is written sealed and every code peppered by MfaSecretVault, the only place
 * that does either, when `MFA_SECRETS_AT_REST` is on AND the reader marker
 * was armed when this process booted (a release step ran after a version that
 * reads both forms had booted: database/release-markers.ts). Otherwise the
 * legacy form is written (plaintext secret, bare SHA-256), which the version
 * before this one reads. So the first deploy of this code never seals,
 * whatever the setting. Every form reads either way.
 */
@Injectable()
export class MfaService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MfaService.name);
  private readonly vault: MfaSecretVault;
  /** `MFA_SECRETS_AT_REST` as configured. */
  private readonly atRestSetting: boolean;
  /** What is written: the setting AND an armed marker, decided once at boot (legacy until then). */
  private atRest = false;

  constructor(
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
  ) {
    // Fails the boot, naming the variable, without a usable key outside
    // development and test (env.validation.ts refuses that first), and on a
    // setting that is neither true nor false.
    this.vault = mfaVaultFromEnv(name => configService.get<string>(name), {
      allowDevelopmentKey: allowsMfaDevelopmentKey(configService.get<string>('NODE_ENV')),
    });
    this.atRestSetting = mfaSecretsAtRestFromEnv(name => configService.get<unknown>(name));
  }

  /**
   * Records that a version reading both forms has booted, and decides once
   * what this process writes: sealed and peppered only with the setting on
   * and the marker armed. A marker that cannot be read leaves the legacy
   * form, which every version reads (logged, never fatal).
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const { db } = this.connection;
      if (db === undefined) {
        throw new Error('no database handle');
      }
      const state = await recordReaderBoot(db, MFA_READER_MARKER);
      this.atRest = this.atRestSetting && state === 'armed';
      if (this.atRestSetting && !this.atRest) {
        this.logger.warn(
          'MFA_SECRETS_AT_REST is on, but no release has run since a version that reads sealed values booted: writing the legacy form until the next deploy',
        );
      }
    } catch (err) {
      this.atRest = false;
      this.logger.error('Two-step reader marker could not be recorded: writing the legacy form', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Starts a setup after re-authentication. 409 MFA_ALREADY_ENABLED when it
   * is on (it would otherwise replace the owner's secret). An account with a
   * password sends it (400 CURRENT_PASSWORD_INCORRECT); one without (Google,
   * Facebook, Apple) needs a session signed in less than ten minutes ago (403
   * RECENT_SIGN_IN_REQUIRED). Only a pending secret is stored, for ten
   * minutes; the backup codes come with the confirmation.
   */
  async startSetup(
    userId: string,
    sessionId: string | undefined,
    currentPassword: string | undefined,
  ): Promise<MfaSetupResult> {
    const account = await this.usersService.findMfaAccount(userId);
    if (isMfaOn(account.mfaSettings)) {
      throw new ConflictException(appError('MFA_ALREADY_ENABLED'));
    }
    await this.assertRecentAuthentication(account, userId, sessionId, currentPassword);

    const secret = toBase32(randomBytes(TOTP_SECRET_BYTES));
    const otpauthUrl = otpauthUrlFor(secret, account.email);
    const qrCode = await qrcode.toDataURL(otpauthUrl);

    const started = await this.usersService.startTotpSetup(
      userId,
      account.mfaSettings?.pendingTotpSecret ?? null,
      this.storedSecret(secret, userId),
      new Date(),
    );
    if (!started) {
      // Since the read above: turned on by another request (409), or another
      // setup won the race (its QR is the one that works: start again).
      const now = await this.usersService.findMfaAccount(userId);
      if (now.mfaSettings?.isEnabled === true) {
        throw new ConflictException(appError('MFA_ALREADY_ENABLED'));
      }
      throw new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
    }
    this.logger.log('Two-step verification setup started', { userId });
    return { qrCode, otpauthUrl, manualEntryKey: secret };
  }

  /**
   * Checks a first code from the app against the pending setup; writes
   * nothing. 400 MFA_SETUP_NOT_FOUND: none pending, pending for ten minutes or more, or
   * a pending secret that does not open (empty, another account's, a key no
   * longer configured): the user starts again, and it is not counted as a
   * wrong code. 409 MFA_ALREADY_ENABLED. Called by
   * `MfaChallengeService.confirmSetup` (limit and used-code mark).
   */
  async checkSetupCode(userId: string, code: string): Promise<MfaSetupCodeCheck> {
    const account = await this.usersService.findMfaAccount(userId);
    const settings = account.mfaSettings;
    if (isMfaOn(settings)) {
      throw new ConflictException(appError('MFA_ALREADY_ENABLED'));
    }
    const secret = settings?.pendingTotpSecret;
    const createdAt = settings?.pendingTotpCreatedAt;
    if (
      typeof secret !== 'string' ||
      !(createdAt instanceof Date) ||
      Date.now() - createdAt.getTime() >= MFA_SETUP_TTL_MS
    ) {
      throw new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
    }
    const opened = this.openSecret(secret, userId);
    if (opened === null) {
      throw new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
    }
    return { isValid: totpMatches(opened, code), secret };
  }

  /**
   * Turns two-step on with the pending secret a first code proved (`pending`,
   * as stored): the secret is written afresh in the form the setting asks for
   * (sealed under the current key, or plaintext while it is off), whatever
   * form the pending one has; the backup codes are made now and returned
   * once, only their hashes kept. 400 MFA_SETUP_NOT_FOUND
   * when that secret is no longer the pending one (a newer setup, a concurrent
   * confirm) or no longer opens.
   */
  async activateSetup(userId: string, pending: string): Promise<string[]> {
    const opened = this.openSecret(pending, userId);
    if (opened === null) {
      throw new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
    }
    const backupCodes = this.generateBackupCodes();
    const activated = await this.usersService.activatePendingTotp(
      userId,
      pending,
      this.storedSecret(opened, userId),
      backupCodes.map(code => this.storedCode(code)),
      new Date(),
    );
    if (!activated) {
      throw new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
    }
    this.logger.log('Two-step verification turned on', { userId });
    return backupCodes;
  }

  /**
   * Whether a code proves the account: six digits from the app (the TOTP
   * secret, `totpSecretOf`), or one of its backup codes. Spends nothing. 400
   * MFA_NOT_ENABLED when two-step is off. Callers go through
   * `MfaChallengeService.verifyAccountCode` (limit, replay mark, spending).
   */
  async checkAccountCode(userId: string, code: string): Promise<MfaCodeCheck> {
    const account = await this.usersService.findMfaAccount(userId);
    const settings = account.mfaSettings;
    const secret = isMfaOn(settings) ? totpSecretOf(settings) : null;
    if (secret === null) {
      throw new BadRequestException(appError('MFA_NOT_ENABLED'));
    }
    if (isMfaBackupCode(code)) {
      const entry = this.vault.findCode(code, settings?.backupCodes ?? []);
      return { isValid: entry !== null, backupCodeHash: entry };
    }
    const opened = this.openSecret(secret, userId);
    return { isValid: opened !== null && totpMatches(opened, code), backupCodeHash: null };
  }

  /**
   * Spends a backup code a check accepted, atomically: the codes left, or
   * null when it is gone (spent or replaced since the check).
   */
  async spendBackupCode(userId: string, backupCodeHash: string): Promise<string[] | null> {
    const left = await this.usersService.consumeBackupCode(userId, backupCodeHash);
    if (left !== null) {
      this.logger.log('Backup code used', { userId });
    }
    return left;
  }

  /**
   * Puts back a backup code whose action did not go through
   * (UsersService.restoreBackupCode, which writes only into the set it came
   * from). When that misses because the release step wrapped the set's bare
   * hashes in between (the set read now is exactly `left` upgraded), it
   * retries once against that set, with the code in the form this process
   * writes (`storedCodeHash`: peppered only while sealing is on).
   */
  async restoreBackupCode(userId: string, backupCodeHash: string, left: string[]): Promise<void> {
    let restored = await this.usersService.restoreBackupCode(userId, backupCodeHash, left);
    if (!restored) {
      const upgraded = left.map(entry => this.vault.upgradeCodeHash(entry));
      const changed = upgraded.some((entry, index) => entry !== left[index]);
      const now = (await this.usersService.findMfaAccount(userId)).mfaSettings?.backupCodes ?? [];
      if (
        (changed || isBareCodeHash(backupCodeHash)) &&
        now.length === upgraded.length &&
        upgraded.every(entry => now.includes(entry))
      ) {
        restored = await this.usersService.restoreBackupCode(
          userId,
          this.storedCodeHash(backupCodeHash),
          upgraded,
        );
      }
    }
    if (restored) {
      this.logger.log('Backup code kept: its action did not go through', { userId });
    }
  }

  /** Records that a two-step code was accepted now. */
  async recordUse(userId: string): Promise<void> {
    await this.usersService.recordMfaUse(userId);
  }

  /** Turns two-step off, after the caller checked a code. 400 MFA_NOT_ENABLED when off. */
  async disable(userId: string): Promise<MfaStatusResult> {
    const disabled = await this.usersService.disableMfa(userId);
    if (!disabled) {
      throw new BadRequestException(appError('MFA_NOT_ENABLED'));
    }
    this.logger.log('Two-step verification turned off', { userId });
    return { isEnabled: false, backupCodesRemaining: 0 };
  }

  /**
   * New backup codes in place of the old ones, after the caller checked a
   * code; returned once. 400 MFA_NOT_ENABLED when two-step is off. The write
   * compares the codes read here: when another renewal replaced them first,
   * this one writes nothing and is refused as a stale code (400
   * VERIFICATION_CODE_INVALID), so two renewals never both return codes.
   */
  async regenerateBackupCodes(userId: string): Promise<string[]> {
    const account = await this.usersService.findMfaAccount(userId);
    if (!isMfaOn(account.mfaSettings)) {
      throw new BadRequestException(appError('MFA_NOT_ENABLED'));
    }
    const backupCodes = this.generateBackupCodes();
    const replaced = await this.usersService.replaceBackupCodes(
      userId,
      account.mfaSettings?.backupCodes ?? [],
      backupCodes.map(code => this.storedCode(code)),
    );
    if (!replaced) {
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }
    this.logger.log('Backup codes replaced', { userId });
    return backupCodes;
  }

  /**
   * Whether two-step is on, and how many backup codes can still sign in:
   * only entries that can match a code (bare, or under a configured key), so
   * codes under a key no longer configured are not promised as a way back in.
   */
  async getStatus(userId: string): Promise<MfaStatusResult> {
    const account = await this.usersService.findMfaAccount(userId);
    const isEnabled = isMfaOn(account.mfaSettings);
    const codes = isEnabled ? (account.mfaSettings?.backupCodes ?? []) : [];
    return {
      isEnabled,
      backupCodesRemaining: codes.filter(entry => this.vault.isReadableCode(entry)).length,
    };
  }

  /**
   * Re-authentication for setup. The password, when the account has one;
   * otherwise a recent sign-in: the session the access token names was
   * signed in less than ten minutes ago, by the sign-in time its refresh
   * token carries (copied through every refresh, so a refresh does not make
   * it younger; a token without one is not recent).
   */
  private async assertRecentAuthentication(
    account: MfaAccount,
    userId: string,
    sessionId: string | undefined,
    currentPassword: string | undefined,
  ): Promise<void> {
    if (typeof account.password === 'string' && account.password !== '') {
      const matches =
        currentPassword !== undefined &&
        (await verifyUserPassword(account.password, currentPassword));
      if (!matches) {
        throw new BadRequestException(appError('CURRENT_PASSWORD_INCORRECT'));
      }
      return;
    }
    const signedInAt =
      sessionId !== undefined ? await this.tokenService.sessionAuthTime(userId, sessionId) : null;
    if (signedInAt === null || Date.now() - signedInAt.getTime() >= MFA_RECENT_SIGN_IN_MS) {
      throw new ForbiddenException(appError('RECENT_SIGN_IN_REQUIRED'));
    }
  }

  /** A TOTP secret as it is written: sealed while sealing is on (`atRest`), plaintext otherwise. */
  private storedSecret(secret: string, userId: string): string {
    return this.atRest ? this.vault.sealTotpSecret(secret, userId) : secret;
  }

  /** A backup code as it is written: peppered while sealing is on, a bare SHA-256 otherwise. */
  private storedCode(code: string): string {
    return this.storedCodeHash(sha256Hex(code));
  }

  /** A code's SHA-256 (hex), or an entry as stored, in the form this process writes. */
  private storedCodeHash(entry: string): string {
    return this.atRest ? this.vault.upgradeCodeHash(entry) : entry;
  }

  /**
   * A stored TOTP secret opened for its account, or null (logged, never the
   * value): empty, another account's ciphertext, a changed byte, or a key
   * that is no longer configured (`MFA_ENCRYPTION_KEY_PREVIOUS` dropped too
   * early; the release step's key guard refuses to deploy that).
   */
  private openSecret(stored: string, userId: string): string | null {
    const read = this.vault.openTotpSecret(stored, userId);
    if (read.ok) {
      return read.secret;
    }
    this.logger.error('Two-step secret could not be read', { userId, reason: read.reason });
    return null;
  }

  private generateBackupCodes(): string[] {
    const codes = new Set<string>();
    while (codes.size < MFA_BACKUP_CODES_COUNT) {
      let code = '';
      for (let j = 0; j < MFA_BACKUP_CODE_LENGTH; j++) {
        code += BACKUP_CODE_ALPHABET.charAt(randomInt(BACKUP_CODE_ALPHABET.length));
      }
      codes.add(code);
    }
    return [...codes];
  }
}
