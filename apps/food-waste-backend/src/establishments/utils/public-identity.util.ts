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
 * store approved before this existed got them from the `public-store-identity`
 * release step and migration 20261123-02.
 *
 * Runs after the approval is saved, as its own compare-and-set writes: the
 * unique address index may refuse a candidate, and that retry must not undo
 * or repeat the approval.
 *
 * Returns the store's address, or null when it has none: every candidate was
 * taken, or the store is gone.
 */
export async function claimPublicIdentity(
  model: Model<EstablishmentDocument>,
  id: Types.ObjectId,
  approvedAt: Date,
): Promise<string | null> {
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
    return null;
  }
  let slug = store.publicSlug ?? null;
  if (!slug) {
    slug = await claimPublicSlug(
      store,
      id,
      slugClaimWith(async (filter, update) => {
        const result = await model.updateOne(filter, update).exec();
        return result;
      }, id),
    );
  }
  if (!slug) {
    // Null from the claim also means another write set the address first.
    const now = await model
      .findById(id)
      .select('publicSlug')
      .lean<{ publicSlug?: string | null } | null>()
      .exec();
    slug = now?.publicSlug ?? null;
  }
  if (!store.foundingPartnerAt && isFoundingPartnerApproval(approvedAt)) {
    await model
      .updateOne({ _id: id, foundingPartnerAt: null }, { $set: { foundingPartnerAt: approvedAt } })
      .exec();
  }
  return slug;
}

/**
 * The stores that have been approved: active, suspended or closed (INACTIVE),
 * not deleted. A suspended or closed store was approved once and keeps what
 * that gave it. Listed, not "anything but PENDING and REJECTED": a document
 * with no status, or a status added later, was never approved. Read by
 * migration 20261123-02 and the `public-store-identity` release step.
 */
export const APPROVED_STORE_FILTER = {
  status: {
    $in: [EstablishmentStatus.ACTIVE, EstablishmentStatus.SUSPENDED, EstablishmentStatus.INACTIVE],
  },
  isDeleted: { $ne: true },
} as const;
