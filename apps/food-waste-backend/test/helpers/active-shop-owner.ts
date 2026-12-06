import { UserRole, UserStatus } from '@foodwaste/shared';
import { Types, type Connection } from 'mongoose';

/**
 * Writes an ACTIVE merchant account to be a shop's `ownerId`, and returns its
 * id. Order creation refuses a shop whose owner is not ACTIVE or cannot be
 * found (`ownerLetsShopTrade`, `OrdersService.create`), so a spec that places
 * an order needs the shop's owner on file, not a bare id.
 */
export async function insertActiveShopOwner(
  connection: Connection,
  id: Types.ObjectId = new Types.ObjectId(),
): Promise<Types.ObjectId> {
  await connection.collection('users').updateOne(
    { _id: id },
    {
      $set: {
        email: `owner-${id.toHexString()}@example.test`,
        firstName: 'Shop',
        lastName: 'Owner',
        role: UserRole.MERCHANT,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
      },
    },
    { upsert: true },
  );
  return id;
}
