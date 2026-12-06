import { ENGINE_RECIPIENT_REASONS, UserRole, UserStatus } from '@foodwaste/shared';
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
} from '../../../consent/favorite-back-consent';
import { sendPreferenceBlockOf } from '../../../preferences/send-preference';
import { noticeLocale } from '../../../i18n/notification-copy';
import { hashToken, latestUnique } from '../../../utils/push-device-result.util';

import { NotificationTrigger } from '../../../types/notification.types';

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

/** One item's saved favourites: active, of this offer or shop, muted or not. */
const savedOf = (type: FavoriteType, itemId: Types.ObjectId): Record<string, unknown> => ({
  type,
  itemId,
  isActive: true,
});

/** The offer's saved favourites: active, of this offer, muted or not. */
const savedFavouriteOf = (offerId: Types.ObjectId): Record<string, unknown> =>
  savedOf(FavoriteType.OFFER, offerId);

/** The shop's saved favourites (`price_reduced`): active, of this shop, muted or not. */
export const savedShopFavouriteOf = (shopId: Types.ObjectId): Record<string, unknown> =>
  savedOf(FavoriteType.ESTABLISHMENT, shopId);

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

/** The favourites that still ask about this shop: saved and not muted, by the same switch (`OFFER_MUTED`). */
export const liveShopFavouriteOf = (shopId: Types.ObjectId): Record<string, unknown> => ({
  ...savedShopFavouriteOf(shopId),
  'preferences.pushNotifications': { $ne: OFFER_MUTED['preferences.pushNotifications'] },
});

/** The orders that mean this bag is already coming to the person (`OPEN_ORDER_STATUSES`). */
export const openOrderOn = (offerId: Types.ObjectId): Record<string, unknown> => ({
  status: { $in: OPEN_ORDER_STATUSES },
  'items.offerId': offerId,
});

/** The preference document fields the person rules read, lean; anything may be missing or malformed. */
export interface PushPreferences extends ConsentReadable {
  deviceTokens?: unknown;
  deviceState?: unknown;
}

/** The projection `preferenceBlockOf` and `targetsOf` need (`deviceState` carries each device's OS permission and Offers channel). */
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
  // The master push switch, then the offers category: the check every send makes.
  const switched = sendPreferenceBlockOf(prefs, NotificationTrigger.FAVORITE_BACK, 'push');
  if (switched !== null) {
    return switched === 'master_off' ? 'push_disabled' : 'category_off';
  }
  return null;
}

/**
 * How long a reported `disabled` Offers channel keeps a device out. The app
 * reports at every start and at least daily while used, so an older report is
 * from a phone unopened for a month that may have been turned back on in its
 * settings: one wasted place is cheaper than a person dropped for good.
 */
export const OFFERS_CHANNEL_STATE_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

type Targets =
  | { kind: 'ok'; send: ReadonlySet<string> }
  | { kind: 'none' }
  | { kind: 'denied' }
  | { kind: 'channel_off' };

/** Why a device is left out: its OS refuses the app, or its Offers channel is off. */
type Exclusion = 'denied' | 'channel_off';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * A device state's hash and why it is left out, if it is. The OS refusal
 * comes first, so a device that is both counts as `denied`. A `disabled`
 * channel counts only with a check time no older than
 * OFFERS_CHANNEL_STATE_MAX_AGE_MS (one written by the server; a later one,
 * from a clock ahead of `now`, is recent); no check time, an invalid one or
 * an older one leaves the device in. A non-null object read field by field
 * is safe as a record of unknowns.
 */
const exclusionOf = (state: unknown, now: Date): [string, Exclusion][] => {
  if (typeof state !== 'object' || state === null) {
    return [];
  }
  const { tokenHash, osPermission, offersChannel, offersChannelCheckedAt } = state as Record<
    string,
    unknown
  >;
  if (typeof tokenHash !== 'string') {
    return [];
  }
  if (osPermission === 'denied') {
    return [[tokenHash, 'denied']];
  }
  const recent =
    offersChannelCheckedAt instanceof Date &&
    now.getTime() - offersChannelCheckedAt.getTime() <= OFFERS_CHANNEL_STATE_MAX_AGE_MS;
  return offersChannel === 'disabled' && recent ? [[tokenHash, 'channel_off']] : [];
};

/** Each device's exclusion by hash; a hash recorded twice keeps `denied` over `channel_off`. */
const exclusionsOf = (deviceState: unknown, now: Date): Map<string, Exclusion> => {
  const excluded = new Map<string, Exclusion>();
  const states: unknown[] = Array.isArray(deviceState) ? deviceState : [];
  for (const [hash, why] of states.flatMap(state => exclusionOf(state, now))) {
    if (excluded.get(hash) !== 'denied') {
      excluded.set(hash, why);
    }
  }
  return excluded;
};

/**
 * The devices a send goes to: the person's devices as `dispatch` selects
 * them (the latest NOTIFICATION_DEVICE_TOKENS_MAX, once each), on a retry
 * only those whose last answer was "not now" and still in that list, minus
 * those whose OS refuses notifications or whose Android Offers channel was
 * reported off (`exclusionOf`, judged at `now`). Judged on the devices it
 * would go to: `none`: no such device (`failed: no_device`); `denied`:
 * every one refused by its OS (`skipped: os_denied`); `channel_off`: every
 * one left out, at least one only by its channel (`skipped: channel_off`).
 * Planning asks without `retrying` and keeps only `ok`.
 */
export function targetsOf(
  prefs: PushPreferences,
  now: Date,
  retrying?: readonly string[],
): Targets {
  const tokens = Array.isArray(prefs.deviceTokens) ? prefs.deviceTokens.filter(isText) : [];
  const listed = latestUnique(tokens).slice(-NOTIFICATION_DEVICE_TOKENS_MAX).map(hashToken);
  const hashes = retrying === undefined ? listed : listed.filter(hash => retrying.includes(hash));
  if (hashes.length === 0) {
    return { kind: 'none' };
  }
  const excluded = exclusionsOf(prefs.deviceState, now);
  const targets = hashes.filter(hash => !excluded.has(hash));
  if (targets.length === 0) {
    return hashes.some(hash => excluded.get(hash) === 'channel_off')
      ? { kind: 'channel_off' }
      : { kind: 'denied' };
  }
  return { kind: 'ok', send: new Set(targets) };
}

type RecipientReason = (typeof ENGINE_RECIPIENT_REASONS)[number];
export type RecipientResult =
  { ok: true; locale: AppLocale } | { ok: false; reason: RecipientReason };

/** The three models a recipient check reads. */
export interface RecipientModels {
  user: Model<UserDocument>;
  favorite: Model<FavoriteDocument>;
  order: Model<OrderDocument>;
}

/** What the person is checked against: the offer, its owners, and the favourite that asks about it. */
export interface RecipientSubject {
  offerId: string;
  ownerIds: readonly string[];
  /** `savedFavouriteOf` (favourite-back) or `savedShopFavouriteOf` (price_reduced). */
  favourite: (offer: Types.ObjectId) => Record<string, unknown>;
}

/**
 * Whether this person should still hear about this offer, read at dispatch:
 * three reads at once (account, favourite, open order), judged in order. Each
 * read is served by an index: `_id`; `user_favorites_lookup`
 * ({ userId, type, isActive }) then `itemId`; `{ customerId, status, createdAt }`.
 * The one copy of the account, mute, owner and open-order rules for every
 * message type; only the favourite differs.
 */
export async function recipientVerdict(
  models: RecipientModels,
  userId: string,
  subject: RecipientSubject,
): Promise<RecipientResult> {
  // One spelling for the id, so the owner rule below compares like with like.
  const hex = objectIdHexOf(userId);
  if (hex === null) {
    return { ok: false, reason: 'user_ineligible' };
  }
  const person = new Types.ObjectId(hex);
  const offer = new Types.ObjectId(subject.offerId);
  const [user, favourite, openOrder] = await Promise.all([
    models.user
      .findOne({ _id: person, ...RECIPIENT_ACCOUNT })
      .select('preferences.language')
      .lean<{ preferences?: { language?: unknown } }>()
      .exec(),
    models.favorite
      .findOne({ userId: person, ...subject.favourite(offer) })
      .select('preferences.pushNotifications')
      .lean<{ preferences?: { pushNotifications?: unknown } }>()
      .exec(),
    models.order.exists({ customerId: person, ...openOrderOn(offer) }),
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
  if (subject.ownerIds.includes(hex)) {
    return { ok: false, reason: 'owner' };
  }
  if (openOrder !== null) {
    return { ok: false, reason: 'open_order' };
  }
  return { ok: true, locale: noticeLocale(user.preferences?.language) };
}

/**
 * Whether this person should still hear that this offer is back, read at
 * dispatch (`recipientVerdict` over the offer's own favourite).
 */
@Injectable()
export class FavoriteBackRecipientCheck {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  async check(userId: string, facts: FavoriteBackFacts): Promise<RecipientResult> {
    const verdict = await recipientVerdict(
      { user: this.userModel, favorite: this.favoriteModel, order: this.orderModel },
      userId,
      { offerId: facts.offerId, ownerIds: facts.ownerIds, favourite: savedFavouriteOf },
    );
    return verdict;
  }
}
