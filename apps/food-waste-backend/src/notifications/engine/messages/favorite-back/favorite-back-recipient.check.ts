import { UserRole, UserStatus } from '@foodwaste/shared';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../../../common/constants/document-limits.constant';
import type { AppLocale } from '../../../../common/i18n/request-locale';
import { objectIdHexOf } from '../../../../common/utils/mongo.utils';
import {
  Favorite,
  FavoriteDocument,
  FavoriteType,
} from '../../../../favorites/schemas/favorite.schema';
import { OPEN_ORDER_STATUSES } from '../../../../orders/constants/open-order-statuses.constant';
import { Order, OrderDocument } from '../../../../orders/schemas/order.schema';
import { User, UserDocument } from '../../../../users/schemas/user.schema';
import {
  type ConsentReadable,
  favoriteBackConsentOf,
  offersPushOf,
} from '../../../consent/favorite-back-consent';
import { noticeLocale } from '../../../i18n/notification-copy';
import { hashToken, latestUnique } from '../../../utils/push-device-result.util';

import type { FavoriteBackFacts } from './favorite-back.facts';

/*
 * Who may hear that a saved offer is back: one definition of each rule, read
 * by dispatch (the check below and the engine's preference checks) and by
 * wave planning, which leaves out everyone dispatch would refuse so a wave's
 * places go to people who can receive it. The planning side reads them for a
 * whole wave with `$in`; `wave-dispatch-parity.integration.spec.ts` drives
 * both sides from one table.
 */

/** The account a favourite-back push may reach: an ACTIVE consumer. */
export const RECIPIENT_ACCOUNT = Object.freeze({
  status: UserStatus.ACTIVE,
  role: UserRole.CONSUMER,
});

/** The offer's saved favourites: active, of this offer, muted or not. */
const savedFavouriteOf = (offerId: Types.ObjectId): Record<string, unknown> => ({
  type: FavoriteType.OFFER,
  itemId: offerId,
  isActive: true,
});

/**
 * Muting one offer (owner ruling R3): the favourite's own push switch set to
 * exactly `false`. It stops the pushes about that offer only; the favourite
 * stays saved, and it is never an opt-out or a removal. Missing, null or
 * anything else is not a mute (a favourite saved before the switch existed).
 */
const OFFER_MUTED = Object.freeze({ 'preferences.pushNotifications': false });

/** `OFFER_MUTED` read on one lean favourite, at dispatch. */
const isOfferMuted = (favourite: { preferences?: { pushNotifications?: unknown } }): boolean =>
  favourite.preferences?.pushNotifications === OFFER_MUTED['preferences.pushNotifications'];

/** The favourites that still ask about this offer: saved and not muted (`OFFER_MUTED`). */
export const liveFavouriteOf = (offerId: Types.ObjectId): Record<string, unknown> => ({
  ...savedFavouriteOf(offerId),
  'preferences.pushNotifications': { $ne: OFFER_MUTED['preferences.pushNotifications'] },
});

/** The orders that mean this bag is already coming to the person (`OPEN_ORDER_STATUSES`). */
export const openOrderOn = (offerId: Types.ObjectId): Record<string, unknown> => ({
  status: { $in: OPEN_ORDER_STATUSES },
  'items.offerId': offerId,
});

/** The preference document fields the person rules read, lean; anything may be missing or malformed. */
export interface PushPreferences extends ConsentReadable {
  globalPushEnabled?: unknown;
  deviceTokens?: unknown;
  deviceState?: unknown;
}

/** The projection `preferenceBlockOf` and `targetsOf` need. */
export const PUSH_PREFERENCE_FIELDS =
  'consents channels globalPushEnabled deviceTokens deviceState';

type PreferenceBlock = 'no_consent' | 'push_disabled' | 'category_off';

/**
 * The person's own switches, in dispatch's order: consent to favourite-back
 * pushes, the master push switch, the offers channel. Null when none blocks.
 */
export function preferenceBlockOf(
  prefs: PushPreferences | null | undefined,
): PreferenceBlock | null {
  if (favoriteBackConsentOf(prefs).status !== 'granted') {
    return 'no_consent';
  }
  if (prefs?.globalPushEnabled !== true) {
    return 'push_disabled';
  }
  if (offersPushOf(prefs.channels) === false) {
    return 'category_off';
  }
  return null;
}

type Targets = { kind: 'ok'; send: ReadonlySet<string> } | { kind: 'none' } | { kind: 'denied' };

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** A device state's hash when its OS refuses notifications. A non-null object read field by field is safe as a record of unknowns. */
const deniedHashOf = (state: unknown): string[] => {
  if (typeof state !== 'object' || state === null) {
    return [];
  }
  const { tokenHash, osPermission } = state as Record<string, unknown>;
  return osPermission === 'denied' && typeof tokenHash === 'string' ? [tokenHash] : [];
};

/**
 * The devices a send goes to: the person's devices as `dispatch` selects
 * them (the latest NOTIFICATION_DEVICE_TOKENS_MAX, once each), minus those
 * whose OS refuses notifications, and on a retry only those whose last
 * answer was "not now". `none`: nothing to try (`failed: no_device`);
 * `denied`: devices that all refuse (`skipped: os_denied`). Planning asks
 * without `retrying` and keeps only `ok`.
 */
export function targetsOf(prefs: PushPreferences, retrying?: readonly string[]): Targets {
  const tokens = Array.isArray(prefs.deviceTokens) ? prefs.deviceTokens.filter(isText) : [];
  const hashes = latestUnique(tokens).slice(-NOTIFICATION_DEVICE_TOKENS_MAX).map(hashToken);
  if (hashes.length === 0) {
    return { kind: 'none' };
  }
  const denied = new Set(
    Array.isArray(prefs.deviceState) ? prefs.deviceState.flatMap(deniedHashOf) : [],
  );
  const allowed = hashes.filter(hash => !denied.has(hash));
  if (allowed.length === 0) {
    return { kind: 'denied' };
  }
  const targets =
    retrying === undefined ? allowed : allowed.filter(hash => retrying.includes(hash));
  if (targets.length === 0) {
    return { kind: 'none' };
  }
  return { kind: 'ok', send: new Set(targets) };
}

export const RECIPIENT_REASONS = [
  'user_ineligible',
  'not_favourite',
  'offer_muted',
  'owner',
  'open_order',
] as const;
type RecipientReason = (typeof RECIPIENT_REASONS)[number];
type RecipientResult = { ok: true; locale: AppLocale } | { ok: false; reason: RecipientReason };

/**
 * Whether this person should still hear that this offer is back, read at
 * dispatch: three reads at once (account, favourite, open order), judged in
 * order. Each read is served by an index: `_id`; `user_favorites_lookup`
 * ({ userId, type, isActive }) then `itemId`; `{ customerId, status, createdAt }`.
 */
@Injectable()
export class FavoriteBackRecipientCheck {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  async check(userId: string, facts: FavoriteBackFacts): Promise<RecipientResult> {
    // One spelling for the id, so the owner rule below compares like with like.
    const hex = objectIdHexOf(userId);
    if (hex === null) {
      return { ok: false, reason: 'user_ineligible' };
    }
    const person = new Types.ObjectId(hex);
    const offer = new Types.ObjectId(facts.offerId);
    const [user, favourite, openOrder] = await Promise.all([
      this.userModel
        .findOne({ _id: person, ...RECIPIENT_ACCOUNT })
        .select('preferences.language')
        .lean<{ preferences?: { language?: unknown } }>()
        .exec(),
      this.favoriteModel
        .findOne({ userId: person, ...savedFavouriteOf(offer) })
        .select('preferences.pushNotifications')
        .lean<{ preferences?: { pushNotifications?: unknown } }>()
        .exec(),
      this.orderModel.exists({ customerId: person, ...openOrderOn(offer) }),
    ]);
    if (user === null) {
      return { ok: false, reason: 'user_ineligible' };
    }
    if (favourite === null) {
      return { ok: false, reason: 'not_favourite' };
    }
    if (isOfferMuted(favourite)) {
      return { ok: false, reason: 'offer_muted' };
    }
    if (facts.ownerIds.includes(hex)) {
      return { ok: false, reason: 'owner' };
    }
    if (openOrder !== null) {
      return { ok: false, reason: 'open_order' };
    }
    return { ok: true, locale: noticeLocale(user.preferences?.language) };
  }
}
