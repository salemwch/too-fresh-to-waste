import { UserRole } from '@foodwaste/shared';
import { ForbiddenException } from '@nestjs/common';
import { Model, Types } from 'mongoose';

import { appError } from '../../common/errors';
import { objectIdHexOf, refIdOf } from '../../common/utils/mongo.utils';
import type { EstablishmentDocument } from '../schemas/establishment.schema';

/** The fields of `req.user` that decide which establishments a caller may see. */
export interface EstablishmentScopeCaller {
  userId: string;
  role: UserRole | string;
  assignedEstablishmentId?: string | null | undefined;
}

/**
 * The establishments a query may read: a list of ids, or `null` for "every
 * establishment", which only an administrator or a moderator ever gets.
 * An empty list means "none" and must match nothing, never everything.
 * Every id in a scope is lowercase hex (`objectIdHexOf`), so an id named in
 * uppercase is the same id, never a stranger.
 */
export type EstablishmentScope = string[] | null;

/** Ids in their one spelling, without anything that is not 24 hex characters. */
function hexIdsOf(ids: readonly string[] | undefined): string[] {
  return (ids ?? []).flatMap(id => {
    const hex = objectIdHexOf(id);
    return hex === null ? [] : [hex];
  });
}

/**
 * Which establishments the caller may see figures for, given the ones the
 * request named.
 *
 * - Administrator / moderator: what they named, or every establishment.
 * - Location manager: only the establishment they are assigned to, whatever
 *   the request named (they have exactly one by construction).
 * - Merchant: the establishments they own. A request naming some of them
 *   narrows to those; a request naming only establishments they do not own
 *   falls back to their own set, never to the foreign ids and never to "all".
 * - Anyone else: none.
 *
 * `AnalyticsService.resolveEffectiveEstablishmentIds` delegates here, so the
 * business-metrics and quick-stats routes apply the same rule.
 */
export async function resolveEstablishmentScope(
  establishmentModel: Model<EstablishmentDocument>,
  caller: EstablishmentScopeCaller,
  requestedEstablishmentIds?: readonly string[],
): Promise<EstablishmentScope> {
  const requested = hexIdsOf(requestedEstablishmentIds);

  switch (caller.role) {
    case UserRole.ADMIN:
    case UserRole.MODERATOR:
      return requested.length > 0 ? [...requested] : null;

    case UserRole.LOCATION_MANAGER:
      return caller.assignedEstablishmentId ? hexIdsOf([caller.assignedEstablishmentId]) : [];

    case UserRole.MERCHANT: {
      if (!Types.ObjectId.isValid(caller.userId)) {
        return [];
      }
      const owned = await establishmentModel
        .find({ ownerId: new Types.ObjectId(caller.userId) })
        .select('_id')
        .lean();
      const ownedIds = hexIdsOf(owned.map(e => String(e._id)));
      if (requested.length === 0) {
        return ownedIds;
      }
      const ownedSet = new Set(ownedIds);
      const intersected = requested.filter(id => ownedSet.has(id));
      return intersected.length > 0 ? intersected : ownedIds;
    }

    default:
      return [];
  }
}

/**
 * Refuses (403 ESTABLISHMENT_NOT_YOURS) an establishment outside the scope.
 * `establishmentId` may be an id or a document whose ref a `$lookup`
 * replaced; a missing one is outside every scope but "every establishment".
 */
export function assertInEstablishmentScope(
  scope: EstablishmentScope,
  establishmentId: unknown,
): void {
  if (scope === null) {
    return;
  }
  const ref = refIdOf(establishmentId);
  const id = ref === undefined ? null : objectIdHexOf(ref);
  if (id === null || !scope.includes(id)) {
    throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
  }
}

/**
 * The scope narrowed to the one establishment a request names: that
 * establishment when it is inside the scope, a 403 when it is not (never the
 * caller's own set in its place), the scope itself when nothing is named.
 */
export function narrowEstablishmentScope(
  scope: EstablishmentScope,
  requestedEstablishmentId?: string,
): EstablishmentScope {
  if (requestedEstablishmentId === undefined) {
    return scope;
  }
  assertInEstablishmentScope(scope, requestedEstablishmentId);
  // In scope, so 24 hex characters: the scope's spelling is its lowercase.
  return [requestedEstablishmentId.toLowerCase()];
}

/**
 * `resolveEstablishmentScope` for a route that refuses rather than answers
 * empty: a location manager with no assignment gets 403, and a named
 * establishment outside the scope gets 403 (`narrowEstablishmentScope`).
 * A merchant who owns nothing still gets an empty scope, as before.
 */
export async function resolveRequiredEstablishmentScope(
  establishmentModel: Model<EstablishmentDocument>,
  caller: EstablishmentScopeCaller,
  requestedEstablishmentId?: string,
): Promise<EstablishmentScope> {
  const scope = await resolveEstablishmentScope(establishmentModel, caller);
  if (caller.role === UserRole.LOCATION_MANAGER && scope?.length === 0) {
    throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
  }
  return narrowEstablishmentScope(scope, requestedEstablishmentId);
}

/**
 * The one point a location manager works on, for a route that answers for a
 * single establishment: their assignment, or 403 without one or for a
 * request naming another point (`resolveRequiredEstablishmentScope`).
 */
export async function resolveLocationManagerPoint(
  establishmentModel: Model<EstablishmentDocument>,
  caller: EstablishmentScopeCaller,
  requestedEstablishmentId?: string,
): Promise<string> {
  const scope = await resolveRequiredEstablishmentScope(
    establishmentModel,
    caller,
    requestedEstablishmentId,
  );
  const [point] = scope ?? [];
  // Only a caller who is not a location manager gets here with no point (an
  // admin's "every establishment", a merchant who owns none): refused too.
  if (point === undefined || caller.role !== UserRole.LOCATION_MANAGER) {
    throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
  }
  return point;
}

/**
 * The `$match` fragment for a scope: nothing for "every establishment", an
 * `$in` otherwise. An empty scope yields `$in: []`, which matches nothing.
 */
export function establishmentScopeMatch(
  scope: EstablishmentScope,
  field = 'establishmentId',
): Record<string, { $in: Types.ObjectId[] }> {
  if (scope === null) {
    return {};
  }
  return { [field]: { $in: scope.map(id => new Types.ObjectId(id)) } };
}
