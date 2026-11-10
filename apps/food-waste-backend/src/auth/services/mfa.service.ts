import { createHash, randomBytes, randomInt } from 'crypto';

import { MFA_BACKUP_CODE_LENGTH, isMfaBackupCode } from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import * as qrcode from 'qrcode';
import * as speakeasy from 'speakeasy';

import { appError } from '../../common/errors';
import type { MfaAccount } from '../../users/user.service';
import { UsersService } from '../../users/user.service';
import { verifyUserPassword } from '../utils/password-hash';

import { TokenService } from './token.service';

/** The name the authenticator app shows above the code. */
export const MFA_ISSUER = 'Too Fresh To Waste';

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
/** Two 30-second steps either side of now, for a phone clock a minute off. */
const TOTP_WINDOW = 2;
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

const hashBackupCode = (code: string): string => createHash('sha256').update(code).digest('hex');

type MfaSettingsRead = NonNullable<MfaAccount['mfaSettings']>;

/**
 * The TOTP secret two-step checks codes against: `totpSecret`, or, for an
 * account turned on by the flow before 2026-11 (which wrote no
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
 * and, for a right backup code, its hash (spent by `spendBackupCode` only
 * when the action it proves goes ahead).
 */
export interface MfaCodeCheck {
  isValid: boolean;
  backupCodeHash: string | null;
}

/** A first code checked against the pending setup: the secret it proves. */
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
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
  ) {}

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
    const otpauthUrl = speakeasy.otpauthURL({
      secret,
      encoding: 'base32',
      label: `${MFA_ISSUER}:${account.email}`,
      issuer: MFA_ISSUER,
    });
    const qrCode = await qrcode.toDataURL(otpauthUrl);

    const started = await this.usersService.startTotpSetup(
      userId,
      account.mfaSettings?.pendingTotpSecret ?? null,
      secret,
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
   * nothing. 400 MFA_SETUP_NOT_FOUND: none pending, or pending for ten
   * minutes or more. 409 MFA_ALREADY_ENABLED. Called by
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
    return { isValid: this.totpMatches(secret, code), secret };
  }

  /**
   * Turns two-step on with the pending secret a first code proved: the backup
   * codes are made now and returned once (only their hashes are kept). 400
   * MFA_SETUP_NOT_FOUND when that secret is no longer the pending one (a newer
   * setup, a concurrent confirm).
   */
  async activateSetup(userId: string, secret: string): Promise<string[]> {
    const backupCodes = this.generateBackupCodes();
    const activated = await this.usersService.activatePendingTotp(
      userId,
      secret,
      backupCodes.map(hashBackupCode),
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
      const hash = hashBackupCode(code);
      const isValid = settings?.backupCodes?.includes(hash) === true;
      return { isValid, backupCodeHash: isValid ? hash : null };
    }
    return { isValid: this.totpMatches(secret, code), backupCodeHash: null };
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

  /** Puts back a backup code whose action did not go through (UsersService.restoreBackupCode). */
  async restoreBackupCode(userId: string, backupCodeHash: string, left: string[]): Promise<void> {
    const restored = await this.usersService.restoreBackupCode(userId, backupCodeHash, left);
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
      backupCodes.map(hashBackupCode),
    );
    if (!replaced) {
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }
    this.logger.log('Backup codes replaced', { userId });
    return backupCodes;
  }

  async getStatus(userId: string): Promise<MfaStatusResult> {
    const account = await this.usersService.findMfaAccount(userId);
    const isEnabled = isMfaOn(account.mfaSettings);
    return {
      isEnabled,
      backupCodesRemaining: isEnabled ? (account.mfaSettings?.backupCodes?.length ?? 0) : 0,
    };
  }

  /** Emergency tokens (stored hashed; nothing accepts them yet). 400 MFA_NOT_ENABLED when off. */
  async generateEmergencyTokens(userId: string): Promise<string[]> {
    const account = await this.usersService.findMfaAccount(userId);
    if (!isMfaOn(account.mfaSettings)) {
      throw new BadRequestException(appError('MFA_NOT_ENABLED'));
    }
    const emergencyTokens = this.generateBackupCodes();
    await this.usersService.updateMfaSettings(userId, {
      emergencyTokens: emergencyTokens.map(hashBackupCode),
    });
    this.logger.log('Emergency tokens generated', { userId });
    return emergencyTokens;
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

  private totpMatches(secret: string, code: string): boolean {
    return speakeasy.totp.verify({ secret, encoding: 'base32', token: code, window: TOTP_WINDOW });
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
