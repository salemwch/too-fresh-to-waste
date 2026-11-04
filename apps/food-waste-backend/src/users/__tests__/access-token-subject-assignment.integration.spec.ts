/**
 * The point a location manager works on is decided by the one lookup every
 * request makes (`UsersService.findAccessTokenSubject`, read by JwtStrategy;
 * `findAccessTokenSubjects`, the socket re-check), against a real MongoDB.
 *
 * What was wrong: both passed `assignedEstablishmentId` straight from the
 * user row, so the manager of a point that was closed (soft-deleted) or moved
 * to another company kept running it. The assignment now counts only when the
 * point exists, is not deleted, and belongs to the manager's company;
 * otherwise the account has no assignment (fail closed, never an error). A
 * paused point (suspended, inactive) still counts: its manager keeps access
 * when a plan lapses, as the owner does.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/users/__tests__/access-token-subject-assignment
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { User, UserSchema, type UserDocument } from '../schemas/user.schema';
import { UsersService } from '../user.service';

const MONGO_URI = requireMongoTestUri();

describe("the access-token subject carries a manager's point only while it holds - real MongoDB", () => {
  let connection: Connection;
  let users: UsersService;

  const org = new Types.ObjectId();
  const otherOrg = new Types.ObjectId();
  const owner = new Types.ObjectId();

  const POINTS = {
    open: { _id: new Types.ObjectId(), organizationId: org },
    paused: {
      _id: new Types.ObjectId(),
      organizationId: org,
      status: 'suspended',
      isActive: false,
    },
    inactive: { _id: new Types.ObjectId(), organizationId: org, status: 'inactive' },
    closed: {
      _id: new Types.ObjectId(),
      organizationId: org,
      isDeleted: true,
      deletedAt: new Date(),
    },
    moved: { _id: new Types.ObjectId(), organizationId: otherOrg },
    noCompany: { _id: new Types.ObjectId() },
  };
  /** A point id with no establishment behind it. */
  const missingPoint = new Types.ObjectId();

  /** Manager → the point they are assigned to, and whether it must count. */
  const MANAGERS = {
    open: { id: new Types.ObjectId(), point: POINTS.open._id, counts: true },
    paused: { id: new Types.ObjectId(), point: POINTS.paused._id, counts: true },
    inactive: { id: new Types.ObjectId(), point: POINTS.inactive._id, counts: true },
    closed: { id: new Types.ObjectId(), point: POINTS.closed._id, counts: false },
    moved: { id: new Types.ObjectId(), point: POINTS.moved._id, counts: false },
    noCompanyPoint: { id: new Types.ObjectId(), point: POINTS.noCompany._id, counts: false },
    missing: { id: new Types.ObjectId(), point: missingPoint, counts: false },
  };
  /** In no company, assigned to a point in no company: missing equals missing, still nothing. */
  const companyless = new Types.ObjectId();
  const unassigned = new Types.ObjectId();
  const deletedManager = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `access_token_subject_assignment_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const userModel = connection.model(User.name, UserSchema) as unknown as Model<UserDocument>;
    connection.model(Establishment.name, EstablishmentSchema);
    users = Object.create(UsersService.prototype) as UsersService;
    Object.assign(users, { userModel });

    await connection.collection('establishments').insertMany(
      Object.entries(POINTS).map(([city, p]) => ({
        ownerId: owner,
        name: `Point ${city}`,
        status: 'active',
        isActive: true,
        isDeleted: false,
        ...p,
      })),
    );
    const manager = (_id: Types.ObjectId, extra: Record<string, unknown>) => ({
      _id,
      role: UserRole.LOCATION_MANAGER,
      status: UserStatus.ACTIVE,
      tokenRevocationVersion: 2,
      email: `${_id.toString()}@test.tn`,
      organizationId: org,
      ...extra,
    });
    await connection
      .collection('users')
      .insertMany([
        ...Object.values(MANAGERS).map(m => manager(m.id, { assignedEstablishmentId: m.point })),
        manager(companyless, {
          organizationId: undefined,
          assignedEstablishmentId: POINTS.noCompany._id,
        }),
        manager(unassigned, {}),
        manager(deletedManager, {
          assignedEstablishmentId: POINTS.open._id,
          deletedAt: new Date(),
        }),
      ]);
    await connection
      .collection('users')
      .updateOne({ _id: companyless }, { $unset: { organizationId: '' } });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe.each(Object.entries(MANAGERS))('the manager of the %s point', (_name, m) => {
    it(m.counts ? 'keeps the assignment' : 'has no assignment, and no error', async () => {
      const subject = await users.findAccessTokenSubject(m.id.toString());

      expect(subject).not.toBeNull();
      expect(subject?.assignedEstablishmentId?.toString()).toBe(
        m.counts ? m.point.toString() : undefined,
      );
    });
  });

  it('keeps every other field the request check reads', async () => {
    const subject = await users.findAccessTokenSubject(MANAGERS.closed.id.toString());

    expect(subject).toMatchObject({
      email: `${MANAGERS.closed.id.toString()}@test.tn`,
      role: UserRole.LOCATION_MANAGER,
      status: UserStatus.ACTIVE,
      tokenRevocationVersion: 2,
    });
    expect(subject?._id.toString()).toBe(MANAGERS.closed.id.toString());
    expect(subject?.organizationId?.toString()).toBe(org.toString());
  });

  it('a manager in no company never matches a point in no company', async () => {
    const subject = await users.findAccessTokenSubject(companyless.toString());

    expect(subject?.assignedEstablishmentId).toBeUndefined();
  });

  it('an account with no assignment has none', async () => {
    const subject = await users.findAccessTokenSubject(unassigned.toString());

    expect(subject).not.toBeNull();
    expect(subject?.assignedEstablishmentId).toBeUndefined();
  });

  it.each([
    ['a soft-deleted account', deletedManager.toString()],
    ['an id with no account', new Types.ObjectId().toString()],
    ['a 12-character string', 'abcdefghijkl'],
  ])('finds nothing for %s', async (_label, id) => {
    await expect(users.findAccessTokenSubject(id)).resolves.toBeNull();
  });

  it('the socket batch resolves each manager the same way, in one call', async () => {
    const ids = [
      ...Object.values(MANAGERS).map(m => m.id.toString()),
      deletedManager.toString(),
      'not-an-id',
    ];

    const subjects = await users.findAccessTokenSubjects(ids);

    const byId = new Map(subjects.map(s => [s._id.toString(), s]));
    expect(byId.size).toBe(Object.keys(MANAGERS).length);
    for (const m of Object.values(MANAGERS)) {
      expect(byId.get(m.id.toString())?.assignedEstablishmentId?.toString()).toBe(
        m.counts ? m.point.toString() : undefined,
      );
    }
  });

  it('the socket batch of nothing is nothing', async () => {
    await expect(users.findAccessTokenSubjects([])).resolves.toEqual([]);
  });
});
