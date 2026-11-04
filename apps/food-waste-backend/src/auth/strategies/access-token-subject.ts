import { UserRole, UserStatus } from '@foodwaste/shared';
import { type PipelineStage, Types } from 'mongoose';

import { isObjectIdHex } from '../../common/utils/mongo.utils';

/**
 * Whether an access token still authenticates, decided against the account on
 * every request.
 *
 * An access token lives 15 minutes. Trusting its claims for that long meant a
 * demoted administrator kept admin access, and a password reset or "log out of
 * all devices" left every issued token working until it expired. The account
 * is therefore the source of truth: the token only names it (`sub`) and pins
 * the account's `tokenRevocationVersion` at issue (`ver`). Every revocation
 * path bumps that version, so an older token stops working on its next use.
 */

/** Account fields read for the check: the minimum, so the lookup stays cheap. */
export const ACCESS_TOKEN_SUBJECT_FIELDS =
  'email role status tokenRevocationVersion organizationId assignedEstablishmentId';

export interface AccessTokenSubject {
  _id: Types.ObjectId;
  email: string;
  role: UserRole;
  status: UserStatus;
  // Absent on documents written before a field existed (lean reads skip defaults).
  tokenRevocationVersion?: number | null | undefined;
  organizationId?: Types.ObjectId | null | undefined;
  /** Only while it holds (`toAccessTokenSubject`): absent otherwise. */
  assignedEstablishmentId?: Types.ObjectId | null | undefined;
}

/** A row of `accessTokenSubjectPipeline`: the account and its assigned point, if still open. */
export interface AccessTokenSubjectRow extends AccessTokenSubject {
  assignedPoint?: Array<{ organizationId?: Types.ObjectId | null }>;
}

/**
 * The accounts named by `userIds`, soft-deleted ones left out, each with the
 * point it is assigned to when that point still exists and is not deleted:
 * one query for one request or for every open socket at once. An id that is
 * not 24 hex characters names no account.
 *
 * A paused point (suspended, inactive, plan lapsed) is still found: its
 * manager keeps access to it, as its owner does.
 */
export function accessTokenSubjectPipeline(userIds: readonly string[]): PipelineStage[] {
  const ids = userIds.filter(isObjectIdHex).map(id => new Types.ObjectId(id));
  const project: Record<string, 1> = {};
  for (const field of ACCESS_TOKEN_SUBJECT_FIELDS.split(' ')) {
    project[field] = 1;
  }
  return [
    { $match: { _id: { $in: ids }, deletedAt: null } },
    { $project: project },
    {
      $lookup: {
        // The establishments collection; the lookup reads it by `_id` only.
        from: 'establishments',
        localField: 'assignedEstablishmentId',
        foreignField: '_id',
        pipeline: [{ $match: { isDeleted: { $ne: true } } }, { $project: { organizationId: 1 } }],
        as: 'assignedPoint',
      },
    },
  ];
}

/**
 * The subject a row describes. The assignment counts only when its point was
 * found (exists, not deleted) and belongs to the account's own company;
 * otherwise the account has no assignment - fail closed, never an error, so a
 * manager whose point was closed or moved to another company runs nothing.
 * Two missing companies are not one company.
 */
export function toAccessTokenSubject(row: AccessTokenSubjectRow): AccessTokenSubject {
  const { assignedPoint, assignedEstablishmentId, ...account } = row;
  const pointCompany = assignedPoint?.[0]?.organizationId;
  const holds =
    assignedEstablishmentId !== null &&
    assignedEstablishmentId !== undefined &&
    account.organizationId !== null &&
    account.organizationId !== undefined &&
    pointCompany !== null &&
    pointCompany !== undefined &&
    String(pointCompany) === String(account.organizationId);
  return holds ? { ...account, assignedEstablishmentId } : account;
}

export interface AuthenticatedAccount {
  userId: string;
  email: string;
  role: UserRole;
  organizationId?: string;
  assignedEstablishmentId?: string;
  /** The token's `sid`: the session it was issued in, when it names one. */
  sessionId?: string;
}

export interface AccessTokenClaims {
  userId: string;
  ver: number;
  /**
   * The session (refresh-token family) the token was issued in. Absent on
   * tokens issued before the claim existed. HTTP requests only check its
   * shape; long-lived connections check the session itself, because they
   * outlive the token (TokenService findLiveSessionIds), and logout ends it.
   */
  sid?: string;
}

/**
 * The claims of an access token, or null for anything else signed with the
 * same secret. The MFA step token (`{ sub, purpose: 'mfa' }`) is the case
 * that matters: it is issued after the password and before the second factor,
 * so it must never authenticate a request.
 */
export function readAccessTokenClaims(payload: Record<string, unknown>): AccessTokenClaims | null {
  const { sub, ver, purpose, sid } = payload;
  if (purpose !== undefined) {
    return null;
  }
  if (sid !== undefined && (typeof sid !== 'string' || sid === '' || sid.length > 100)) {
    return null;
  }
  if (
    typeof sub !== 'string' ||
    !Types.ObjectId.isValid(sub) ||
    String(new Types.ObjectId(sub)) !== sub
  ) {
    return null;
  }
  if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 0) {
    return null;
  }
  return { userId: sub, ver, ...(typeof sid === 'string' ? { sid } : {}) };
}

export type AccessTokenDecision =
  | { ok: true; account: AuthenticatedAccount }
  | { ok: false; reason: 'no-account' | 'inactive' | 'revoked' };

/**
 * Accept only an ACTIVE account whose current revocation version is exactly
 * the one the token was issued with. Role, email and organisation come from
 * the account, never from the token.
 */
export function decideAccessToken(
  claims: AccessTokenClaims,
  subject: AccessTokenSubject | null,
): AccessTokenDecision {
  if (subject === null) {
    return { ok: false, reason: 'no-account' };
  }
  if (subject.status !== UserStatus.ACTIVE) {
    return { ok: false, reason: 'inactive' };
  }
  // Missing on documents written before the field existed: the schema default.
  if (claims.ver !== (subject.tokenRevocationVersion ?? 0)) {
    return { ok: false, reason: 'revoked' };
  }
  return {
    ok: true,
    account: {
      userId: claims.userId,
      email: subject.email,
      role: subject.role,
      ...(subject.organizationId ? { organizationId: String(subject.organizationId) } : {}),
      ...(subject.assignedEstablishmentId
        ? { assignedEstablishmentId: String(subject.assignedEstablishmentId) }
        : {}),
    },
  };
}
