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
import {
  assertInEstablishmentScope,
  resolveEstablishmentScope,
  resolveLocationManagerPoint,
} from '../establishment-scope.util';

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

/**
 * An id is 24 hex characters in either case (`isObjectIdHex`): the route
 * pipes let "ABC..." through, so the scope compares one spelling. The
 * uppercase spelling of the caller's own point was refused (raw text
 * `includes`) and a merchant's own point named in uppercase fell back to all
 * their points.
 */
describe('ids named in uppercase', () => {
  const SOUSSE = sousse.toUpperCase();
  const MONASTIR = monastir.toUpperCase();
  const manager = { userId: 'm', role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: sousse };
  const owner = { userId: new Types.ObjectId().toHexString(), role: UserRole.MERCHANT };

  it('a manager naming their own point in uppercase gets it, in lowercase', async () => {
    await expect(resolveLocationManagerPoint(modelOwning([]), manager, SOUSSE)).resolves.toBe(
      sousse,
    );
  });

  it('a manager naming another point in uppercase is still refused', async () => {
    await expect(
      resolveLocationManagerPoint(modelOwning([]), manager, MONASTIR),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an uppercase assignment matches the lowercase id it names', async () => {
    const upper = { ...manager, assignedEstablishmentId: SOUSSE };
    await expect(resolveLocationManagerPoint(modelOwning([]), upper, sousse)).resolves.toBe(sousse);
  });

  it('a merchant naming their own point in uppercase narrows to it', async () => {
    await expect(
      resolveEstablishmentScope(modelOwning([sousse, monastir]), owner, [SOUSSE]),
    ).resolves.toEqual([sousse]);
  });

  it('a merchant naming a point they do not own, in uppercase, keeps their own set', async () => {
    const nabeul = new Types.ObjectId().toHexString().toUpperCase();
    await expect(
      resolveEstablishmentScope(modelOwning([sousse, monastir]), owner, [nabeul]),
    ).resolves.toEqual([sousse, monastir]);
  });

  it('an admin naming a point in uppercase gets that point, in lowercase', async () => {
    await expect(
      resolveEstablishmentScope(modelOwning([]), { userId: 'a', role: UserRole.ADMIN }, [SOUSSE]),
    ).resolves.toEqual([sousse]);
  });

  it.each([
    ['an uppercase id', SOUSSE],
    ['an ObjectId', new Types.ObjectId(sousse)],
    ['a populated reference', { _id: new Types.ObjectId(sousse), name: 'Sousse' }],
  ])('assertInEstablishmentScope admits %s of a point in scope', (_label, id) => {
    expect(() => assertInEstablishmentScope([sousse], id)).not.toThrow();
  });

  it.each([
    ['another point in uppercase', MONASTIR],
    ['a 12-character string (raw ObjectId bytes)', 'abcdefghijkl'],
    ['nothing', undefined],
  ])('assertInEstablishmentScope refuses %s', (_label, id) => {
    expect(() => assertInEstablishmentScope([sousse], id)).toThrow(ForbiddenException);
  });

  it('a 12-character string is never a named point', async () => {
    await expect(
      resolveEstablishmentScope(modelOwning([]), { userId: 'a', role: UserRole.ADMIN }, [
        'abcdefghijkl',
      ]),
    ).resolves.toBeNull();
  });
});
