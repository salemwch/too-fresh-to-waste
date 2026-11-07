/**
 * One company with two points and a point of another company, for the specs
 * that prove a location manager works on their own point only.
 *
 * - `owner` owns Sousse and Monastir; `otherOwner` owns Nabeul.
 * - The manager of Sousse must never read or change Monastir's data, though
 *   both points belong to the same owner; a manager with no assignment gets
 *   nothing, never everything.
 *
 * The JWT guard is replaced by `headerAuthGuard`: the `x-test-user` header is
 * `userId:role[:assignedEstablishmentId]` (`asUser` builds it), so each call
 * says who it is without shared mutable state.
 *
 * Used by the orders, offers, inventory, reviews and establishment specs
 * named `location-manager-*.integration.spec.ts`.
 */
import { EstablishmentStatus, UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';

import { decideAccessToken } from '../../src/auth/strategies/access-token-subject';
import { User, UserSchema, type UserDocument } from '../../src/users/schemas/user.schema';
import { UsersService } from '../../src/users/user.service';

export interface PointsFixture {
  owner: Types.ObjectId;
  otherOwner: Types.ObjectId;
  sousse: Types.ObjectId;
  monastir: Types.ObjectId;
  nabeul: Types.ObjectId;
  /** A location manager with no assignment (a user row exists for them). */
  unassignedManager: Types.ObjectId;
  /** The manager assigned to Sousse. */
  sousseManager: Types.ObjectId;
  /** The manager assigned to Monastir: same owner as Sousse, another point. */
  monastirManager: Types.ObjectId;
  /** A merchant who owns none of the three points. */
  otherMerchant: Types.ObjectId;
  admin: Types.ObjectId;
}

export function createPointsFixture(): PointsFixture {
  return {
    owner: new Types.ObjectId(),
    otherOwner: new Types.ObjectId(),
    sousse: new Types.ObjectId(),
    monastir: new Types.ObjectId(),
    nabeul: new Types.ObjectId(),
    unassignedManager: new Types.ObjectId(),
    sousseManager: new Types.ObjectId(),
    monastirManager: new Types.ObjectId(),
    otherMerchant: new Types.ObjectId(),
    admin: new Types.ObjectId(),
  };
}

/**
 * Inserts the users and the three points. `extra` is merged into every
 * establishment document (status, subscription, coordinates, ...), so each
 * spec seeds what its service reads and nothing it does not.
 */
export async function seedPoints(
  connection: Connection,
  f: PointsFixture,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await connection.collection('users').insertMany([
    {
      _id: f.owner,
      role: 'merchant',
      firstName: 'Karim',
      lastName: 'Owner',
      email: 'owner@test.tn',
    },
    { _id: f.otherOwner, role: 'merchant', firstName: 'Bilel', email: 'other@test.tn' },
    { _id: f.otherMerchant, role: 'merchant', firstName: 'Sami', email: 'stranger@test.tn' },
    { _id: f.unassignedManager, role: 'location_manager', firstName: 'Mehdi', email: 'm0@test.tn' },
    { _id: f.sousseManager, role: 'location_manager', firstName: 'Ines', email: 'm1@test.tn' },
    { _id: f.monastirManager, role: 'location_manager', firstName: 'Omar', email: 'm2@test.tn' },
    { _id: f.admin, role: 'admin', firstName: 'Admin', email: 'admin@test.tn' },
  ]);
  const point = (_id: Types.ObjectId, ownerId: Types.ObjectId, city: string) => ({
    _id,
    ownerId,
    name: `Boulangerie ${city}`,
    address: { street: '1 rue Test', city },
    ...extra,
  });
  await connection
    .collection('establishments')
    .insertMany([
      point(f.sousse, f.owner, 'Sousse'),
      point(f.monastir, f.owner, 'Monastir'),
      point(f.nabeul, f.otherOwner, 'Nabeul'),
    ]);
}

/** `x-test-user` value: `userId:role[:assignedEstablishmentId]`. */
export const asUser = (id: Types.ObjectId, role: UserRole, assigned?: Types.ObjectId): string =>
  `${id.toString()}:${role}${assigned ? `:${assigned.toString()}` : ''}`;

/** Stands in for the JWT guard: the caller is whoever `x-test-user` names. */
export const headerAuthGuard: CanActivate = {
  canActivate: (context: ExecutionContext) => {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    const [userId, role, assignedEstablishmentId] = (req.headers['x-test-user'] ?? '').split(':');
    if (!userId) {
      return false;
    }
    req.user = {
      userId,
      role,
      email: 'x@test.local',
      ...(assignedEstablishmentId ? { assignedEstablishmentId } : {}),
    };
    return true;
  },
};

/** `x-test-user` value naming only an account: `accountAuthGuard` reads the rest from it. */
export const asAccount = (id: Types.ObjectId): string => `account:${id.toString()}`;

/**
 * `headerAuthGuard`, except that a caller named with `asAccount` is resolved
 * from their user row the way `JwtStrategy.validate` does on every request:
 * the real `UsersService.findAccessTokenSubject` and `decideAccessToken`, so
 * role, organisation and assignment come from the database, never the header.
 * Only the signature check is left out (the token always carries the
 * account's current version).
 */
export function accountAuthGuard(connection: Connection): CanActivate {
  const userModel = (connection.models[User.name] ??
    connection.model(User.name, UserSchema)) as unknown as Model<UserDocument>;
  const users = Object.create(UsersService.prototype) as UsersService;
  Object.assign(users, { userModel });
  return {
    canActivate: async (context: ExecutionContext) => {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
      }>();
      const header = req.headers['x-test-user'] ?? '';
      if (!header.startsWith('account:')) {
        return headerAuthGuard.canActivate(context) as boolean;
      }
      const userId = header.slice('account:'.length);
      const subject = await users.findAccessTokenSubject(userId);
      const decision = decideAccessToken(
        { userId, ver: subject?.tokenRevocationVersion ?? 0 },
        subject,
      );
      if (!decision.ok) {
        return false;
      }
      req.user = decision.account;
      return true;
    },
  };
}

/**
 * Location managers whose assignment no longer holds, beside one whose point
 * is only paused. Seeded by `seedStaleAssignments` on top of `seedPoints`.
 */
export interface StaleAssignmentFixture {
  /** The owner's company: Sousse, Monastir and the two points below. */
  org: Types.ObjectId;
  /** The other owner's company: Nabeul. */
  otherOrg: Types.ObjectId;
  /** A point of the owner's company, soft-deleted. */
  closedPoint: Types.ObjectId;
  /** A point of the owner's company, suspended and inactive: still the manager's. */
  pausedPoint: Types.ObjectId;
  closedPointManager: Types.ObjectId;
  /** In the owner's company, assigned to Nabeul: a point of another company now. */
  movedPointManager: Types.ObjectId;
  pausedPointManager: Types.ObjectId;
}

export function createStaleAssignmentFixture(): StaleAssignmentFixture {
  return {
    org: new Types.ObjectId(),
    otherOrg: new Types.ObjectId(),
    closedPoint: new Types.ObjectId(),
    pausedPoint: new Types.ObjectId(),
    closedPointManager: new Types.ObjectId(),
    movedPointManager: new Types.ObjectId(),
    pausedPointManager: new Types.ObjectId(),
  };
}

/**
 * Puts the points into their companies, adds the closed and paused points
 * (`extra` merged as in `seedPoints`) and the three managers, ACTIVE accounts
 * of the owner's company. Call after `seedPoints`.
 */
export async function seedStaleAssignments(
  connection: Connection,
  f: PointsFixture,
  s: StaleAssignmentFixture,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const establishments = connection.collection('establishments');
  await establishments.updateMany(
    { _id: { $in: [f.sousse, f.monastir] } },
    { $set: { organizationId: s.org } },
  );
  await establishments.updateOne({ _id: f.nabeul }, { $set: { organizationId: s.otherOrg } });
  const point = (_id: Types.ObjectId, city: string, state: Record<string, unknown>) => ({
    _id,
    ownerId: f.owner,
    organizationId: s.org,
    name: `Boulangerie ${city}`,
    address: { street: '1 rue Test', city },
    ...extra,
    ...state,
  });
  await establishments.insertMany([
    point(s.closedPoint, 'Mahdia', { isDeleted: true, deletedAt: new Date() }),
    point(s.pausedPoint, 'Kairouan', {
      status: EstablishmentStatus.SUSPENDED,
      isActive: false,
      isDeleted: false,
    }),
  ]);
  const manager = (_id: Types.ObjectId, assigned: Types.ObjectId, email: string) => ({
    _id,
    role: UserRole.LOCATION_MANAGER,
    status: UserStatus.ACTIVE,
    tokenRevocationVersion: 0,
    organizationId: s.org,
    assignedEstablishmentId: assigned,
    firstName: 'Manager',
    email,
  });
  await connection
    .collection('users')
    .insertMany([
      manager(s.closedPointManager, s.closedPoint, 'closed@test.tn'),
      manager(s.movedPointManager, f.nabeul, 'moved@test.tn'),
      manager(s.pausedPointManager, s.pausedPoint, 'paused@test.tn'),
    ]);
}

/** The six callers every location-manager scope spec walks. */
export interface ScopeActors {
  /** The manager of Sousse: works on Sousse. */
  ownPointManager: string;
  /** The manager of Monastir: same owner, another point. */
  otherPointManager: string;
  unassignedManager: string;
  owner: string;
  otherMerchant: string;
  admin: string;
}

export function scopeActors(f: PointsFixture): ScopeActors {
  return {
    ownPointManager: asUser(f.sousseManager, UserRole.LOCATION_MANAGER, f.sousse),
    otherPointManager: asUser(f.monastirManager, UserRole.LOCATION_MANAGER, f.monastir),
    unassignedManager: asUser(f.unassignedManager, UserRole.LOCATION_MANAGER),
    owner: asUser(f.owner, UserRole.MERCHANT),
    otherMerchant: asUser(f.otherMerchant, UserRole.MERCHANT),
    admin: asUser(f.admin, UserRole.ADMIN),
  };
}

export interface HttpReply {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

/** One JSON request as `user`; the body is parsed when there is one. */
export async function httpCall(
  base: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  user: string,
  body?: unknown,
): Promise<HttpReply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': user },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const parsed = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, body: parsed, text };
}
