import { EstablishmentStatus } from '@foodwaste/shared';
import type { Model, Types } from 'mongoose';

import type { EstablishmentDocument } from '../schemas/establishment.schema';

import { isFoundingPartnerApproval } from './founding-partner.util';
import { claimPublicSlug, slugClaimWith } from './public-slug.util';

/**
 * What a store gets when an admin approves it (the approval route, or a
 * status change to ACTIVE): its public page address, and Founding Partner
 * when `approvedAt` is on or before 2026-12-31 in Tunis. Each is written only
 * when missing, so a reactivation or a second approval changes nothing; a
 * store approved before this existed got them from the `public-store-addresses`
 * release step and migration 20261123-02.
 *
 * Runs after the approval is saved, as its own compare-and-set writes: the
 * unique address index may refuse a candidate, and that retry must not undo
 * or repeat the approval.
 */
export async function claimPublicIdentity(
  model: Model<EstablishmentDocument>,
  id: Types.ObjectId,
  approvedAt: Date,
): Promise<void> {
  const store = await model
    .findById(id)
    .select('name type address.city publicSlug foundingPartnerAt')
    .lean<{
      name?: string;
      type?: string;
      address?: { city?: string };
      publicSlug?: string | null;
      foundingPartnerAt?: Date | null;
    } | null>()
    .exec();
  if (!store) {
    return;
  }
  if (!store.publicSlug) {
    await claimPublicSlug(
      store,
      id,
      slugClaimWith(async (filter, update) => {
        const result = await model.updateOne(filter, update).exec();
        return result;
      }, id),
    );
  }
  if (!store.foundingPartnerAt && isFoundingPartnerApproval(approvedAt)) {
    await model
      .updateOne({ _id: id, foundingPartnerAt: null }, { $set: { foundingPartnerAt: approvedAt } })
      .exec();
  }
}

/**
 * The stores that have been approved: any status but PENDING and REJECTED, not
 * deleted. A suspended or closed store was approved once and keeps what that
 * gave it. Read by migration 20261123-02 and the `public-store-addresses`
 * release step.
 */
export const APPROVED_STORE_FILTER = {
  status: { $nin: [EstablishmentStatus.PENDING, EstablishmentStatus.REJECTED] },
  isDeleted: { $ne: true },
} as const;
