/**
 * `resolveLocationManagerPoint` answers one point, a location manager's
 * assignment, and refuses everyone else - including callers whose scope is
 * "every establishment" (admin) or a list (merchant), who must never get the
 * first id of it or `undefined` in its place. The HTTP routes that use it
 * send only location managers here, so this is the one place those other
 * callers are proved.
 */
import { UserRole } from '@foodwaste/shared';
import { ForbiddenException } from '@nestjs/common';
import { Model, Types } from 'mongoose';

import type { EstablishmentDocument } from '../../schemas/establishment.schema';
import { resolveLocationManagerPoint } from '../establishment-scope.util';

const sousse = new Types.ObjectId().toHexString();
const monastir = new Types.ObjectId().toHexString();

/** A model whose `find().select().lean()` answers the merchant's shops. */
const modelOwning = (ids: string[]): Model<EstablishmentDocument> =>
  ({
    find: () => ({
      select: () => ({ lean: jest.fn().mockResolvedValue(ids.map(_id => ({ _id }))) }),
    }),
  }) as unknown as Model<EstablishmentDocument>;

describe('resolveLocationManagerPoint', () => {
  const model = modelOwning([sousse]);
  const manager = { userId: 'm', role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: sousse };

  it("answers the manager's assigned point", async () => {
    await expect(resolveLocationManagerPoint(model, manager)).resolves.toBe(sousse);
  });

  it('answers it when the request names it', async () => {
    await expect(resolveLocationManagerPoint(model, manager, sousse)).resolves.toBe(sousse);
  });

  it.each([
    ['a manager naming another point', manager, monastir],
    ['an unassigned manager', { userId: 'm', role: UserRole.LOCATION_MANAGER }, undefined],
    ['an admin (every establishment)', { userId: 'a', role: UserRole.ADMIN }, undefined],
    ['an admin naming a point', { userId: 'a', role: UserRole.ADMIN }, sousse],
    [
      'a merchant who owns the point',
      { userId: new Types.ObjectId().toHexString(), role: UserRole.MERCHANT },
      undefined,
    ],
  ])('refuses %s with 403', async (_who, caller, requested) => {
    await expect(resolveLocationManagerPoint(model, caller, requested)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
