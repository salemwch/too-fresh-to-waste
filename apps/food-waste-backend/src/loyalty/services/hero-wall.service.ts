import { UserRole, UserStatus } from '@foodwaste/shared';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';

import { BAG_IMPACT } from '../../analytics/constants/sustainability.constants';
import { appError } from '../../common/errors';
import { CacheService } from '../../common/services/cache.service';
import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  HERO_WALL_CACHE_KEY,
  HERO_WALL_CACHE_TTL_SECONDS,
  HERO_WALL_MAX_HEROES,
} from '../constants/hero-wall.constants';
import {
  HeroWallConsent,
  LoyaltyAccount,
  LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';

/** What `PATCH /loyalty/hero-wall` accepts: both switches, every time. */
export interface HeroWallConsentInput {
  optedIn: boolean;
  showPhoto: boolean;
}

/** What `PATCH /loyalty/hero-wall` returns: the consent as stored. */
export interface HeroWallConsentView {
  optedIn: boolean;
  showPhoto: boolean;
  optedInAt: Date | null;
}

/**
 * One person on the public wall. These seven keys are the whole contract:
 * no id, email, phone, full last name, address, points or tier, ever.
 */
export interface PublicHero {
  rank: number;
  displayName: string;
  photoUrl: string | null;
  city: string | null;
  bagsSaved: number;
  carbonAvoidedKg: number;
  heroSince: string;
}

export interface HeroWall {
  heroes: PublicHero[];
  total: number;
}

/** An eligible account as the wall aggregation projects it. Never leaves this file. */
interface EligibleHeroRow {
  userId: Types.ObjectId;
  bagsSaved: number;
  showPhoto?: boolean;
  optedInAt: Date;
  firstName: string;
  lastName: string;
  profileImage?: unknown;
  avatar?: unknown;
}

interface WallFacet {
  heroes: EligibleHeroRow[];
  total: Array<{ count: number }>;
}

/** A string field, trimmed; anything that is not a string reads as ''. */
const trimmedString = (path: string): Record<string, unknown> => ({
  $trim: { input: { $cond: [{ $eq: [{ $type: path }, 'string'] }, path, ''] } },
});

/**
 * The first letter of a name, as a whole code point, after NFC so a decomposed
 * "é" is one character rather than "e" plus a lone accent. Leading punctuation,
 * digits or symbols are skipped ("-Ben Salah" -> "B"); no letter, no initial.
 * Arabic letters are single code points; vowel marks are not letters.
 */
const initialOf = (name: string): string => /\p{L}/u.exec(name.normalize('NFC'))?.[0] ?? '';

/**
 * "Yassine B." - or just "Yassine" when there is no last name. Only the first
 * word of the first-name field is published: someone who typed their whole
 * name there must not have it shown in full, because the wall promises a first
 * name and an initial, never a full name. A compound first name ("Mohamed
 * Amine") shows its first part.
 */
const displayNameOf = (firstName: string, lastName: string): string => {
  const given = firstName.normalize('NFC').trim().split(/\s+/)[0] ?? '';
  const initial = initialOf(lastName);
  return initial === '' ? given : `${given} ${initial.toLocaleUpperCase()}.`;
};

/** A first-name field holding an email or a phone number is not a name to publish. */
const NOT_A_NAME = /[@\d]/;

/**
 * `profileImage > avatar > null`, only with photo consent, and only an https
 * URL: the wall is a public page, so a `http:`, `data:` or `javascript:` value
 * is dropped rather than handed to every visitor's browser.
 */
const photoUrlOf = (row: EligibleHeroRow): string | null => {
  if (row.showPhoto !== true) {
    return null;
  }
  // The first candidate that is a usable https URL: a stale http profileImage
  // must not hide a good avatar behind it.
  for (const value of [row.profileImage, row.avatar]) {
    if (typeof value !== 'string' || value.trim() === '') {
      continue;
    }
    try {
      const url = new URL(value.trim());
      if (url.protocol === 'https:') {
        return url.href;
      }
    } catch {
      // Not a URL: try the next candidate.
    }
  }
  return null;
};

/** Grouping key for a shop city: "TUNIS", " tunis " and "Tunis" are one city. */
const cityKeyOf = (city: string): string =>
  city.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');

/**
 * How a city key is shown: each word capitalised ("la marsa" -> "La Marsa",
 * "hammam-sousse" -> "Hammam-Sousse"). Arabic has no case, so it reads as typed.
 */
const cityLabelOf = (key: string): string =>
  key.replace(
    /(^|[\s-])(\p{L})/gu,
    (_match: string, sep: string, letter: string) => `${sep}${letter.toLocaleUpperCase('fr')}`,
  );

/**
 * HeroWallService - who appears on the public Heroes Wall, and their consent.
 *
 * The wall lists people, so it lives beside the data here rather than in
 * `PublicController`, whose contract is "counts, not rows".
 */
@Injectable()
export class HeroWallService {
  constructor(
    @InjectModel(LoyaltyAccount.name) private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly cacheService: CacheService,
  ) {}

  /**
   * Stores both switches in one atomic update, so no interleaving of requests
   * can leave the forbidden state `optedIn: false, showPhoto: true`:
   *
   * - off: `showPhoto` and `optedInAt` are cleared with it.
   * - on, previously off: `optedInAt` restarts now (it is when the person
   *   last chose to be shown).
   * - on, already on: `optedInAt` is kept.
   *
   * The "previously" is read inside the same update (a pipeline update), not
   * from an earlier read, so two concurrent requests cannot both see "off".
   */
  async updateConsent(userId: string, dto: HeroWallConsentInput): Promise<HeroWallConsentView> {
    const now = new Date();
    const optedIn = dto.optedIn;
    const showPhoto = dto.optedIn && dto.showPhoto;
    const wasOn = { $eq: ['$heroWall.optedIn', true] };

    const updated = await this.loyaltyModel
      .findOneAndUpdate(
        { userId: new Types.ObjectId(userId) },
        [
          {
            $set: {
              heroWall: {
                optedIn,
                showPhoto,
                optedInAt: optedIn
                  ? { $cond: [wasOn, { $ifNull: ['$heroWall.optedInAt', now] }, now] }
                  : null,
                updatedAt: now,
              },
            },
          },
        ],
        { new: true },
      )
      .select({ heroWall: 1 })
      .lean<{ heroWall?: Partial<HeroWallConsent> }>()
      .exec();

    if (!updated) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }

    // The next visitor must see the change, not a five-minute-old copy.
    await this.invalidate();

    const stored = updated.heroWall ?? {};
    return {
      optedIn: stored.optedIn === true,
      showPhoto: stored.showPhoto === true,
      optedInAt: stored.optedInAt ?? null,
    };
  }

  /**
   * The public wall, one shared cached entry for every visitor.
   *
   * Known bound: a request computing the wall while a consent change lands can
   * store the pre-change list after the change deleted the key. That copy
   * lives at most `HERO_WALL_CACHE_TTL_SECONDS`, the same bound that applies to
   * an account suspended without any consent change.
   */
  async getWall(): Promise<HeroWall> {
    const wall = await this.cacheService.getOrSet(
      HERO_WALL_CACHE_KEY,
      this.computeWall.bind(this),
      HERO_WALL_CACHE_TTL_SECONDS,
    );
    return wall;
  }

  /** Drops the cached wall so the next request recomputes it. Never throws. */
  async invalidate(): Promise<void> {
    await this.cacheService.del(HERO_WALL_CACHE_KEY);
  }

  /**
   * Eligibility, all of which must hold:
   * - `heroWall.optedIn` (and an `optedInAt`, which the consent writer always
   *   sets with it - an opted-in account without one was not written by it)
   * - loyalty `isActive`, and at least one bag saved (`totalBagsSaved` only:
   *   bags and orders are different numbers, DESIGN.md section 16)
   * - user `status === ACTIVE`, not soft-deleted, `role === consumer`
   * - a first name that is not blank and holds no `@` or digit (an email or a
   *   phone number typed into the field is not a name to publish)
   *
   * Ranked by bags desc, then who joined the wall first, then `_id` so equal
   * rows keep one order between requests. `total` counts every eligible hero,
   * not only the ones that fit under the cap.
   */
  private async computeWall(): Promise<HeroWall> {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          'heroWall.optedIn': true,
          'heroWall.optedInAt': { $type: 'date' },
          isActive: true,
          totalBagsSaved: { $gte: 1 },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
          pipeline: [
            { $match: { status: UserStatus.ACTIVE, role: UserRole.CONSUMER, deletedAt: null } },
            {
              $project: {
                _id: 0,
                firstName: trimmedString('$firstName'),
                lastName: trimmedString('$lastName'),
                profileImage: 1,
                avatar: 1,
              },
            },
          ],
        },
      },
      { $unwind: '$user' },
      { $match: { 'user.firstName': { $ne: '', $not: NOT_A_NAME } } },
      { $sort: { totalBagsSaved: -1, 'heroWall.optedInAt': 1, _id: 1 } },
      {
        $facet: {
          heroes: [
            { $limit: HERO_WALL_MAX_HEROES },
            {
              $project: {
                _id: 0,
                userId: 1,
                bagsSaved: '$totalBagsSaved',
                showPhoto: '$heroWall.showPhoto',
                optedInAt: '$heroWall.optedInAt',
                firstName: '$user.firstName',
                lastName: '$user.lastName',
                profileImage: '$user.profileImage',
                avatar: '$user.avatar',
              },
            },
          ],
          total: [{ $count: 'count' }],
        },
      },
    ];

    const [facet] = await this.loyaltyModel.aggregate<WallFacet>(pipeline).exec();
    const rows = facet?.heroes ?? [];
    const total = facet?.total[0]?.count ?? 0;

    const cities = await this.citiesFor(rows.map(row => row.userId));

    const heroes = rows.map((row, index): PublicHero => ({
      rank: index + 1,
      displayName: displayNameOf(row.firstName, row.lastName),
      photoUrl: photoUrlOf(row),
      city: cities.get(String(row.userId)) ?? null,
      bagsSaved: row.bagsSaved,
      // The /public/impact coefficients, in the same order, so a hero's
      // figure and the platform figure are computed the same way.
      carbonAvoidedKg: Math.round(row.bagsSaved * BAG_IMPACT.avgKgPerBag * BAG_IMPACT.carbonPerKg),
      heroSince: row.optedInAt.toISOString().slice(0, 10),
    }));

    return { heroes, total };
  }

  /**
   * Each hero's city: the shop city that appears on most of their fulfilled
   * orders, ties broken by city name. From the shop's address, never the
   * person's own. Orders at deleted shops count for nothing: shops are
   * soft-deleted (`isDeleted: true`, the document stays) and the schema's
   * soft-delete hook does not reach into a `$lookup`, so the lookup filters it
   * itself; a missing document counts for nothing too. A hero whose orders
   * were all at deleted shops has no city. Spellings that
   * differ only in case or spacing count as one city (shop addresses are typed
   * by hand), shown with each word capitalised.
   *
   * One aggregation for every hero on the page, not one per hero; the final
   * pick is made here, after the spellings are merged.
   */
  private async citiesFor(userIds: Types.ObjectId[]): Promise<Map<string, string>> {
    if (userIds.length === 0) {
      return new Map();
    }

    const pipeline: PipelineStage[] = [
      { $match: { customerId: { $in: userIds }, status: { $in: [...FULFILLED_STATUSES] } } },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'shop',
          pipeline: [
            { $match: { isDeleted: { $ne: true } } },
            { $project: { _id: 0, city: trimmedString('$address.city') } },
          ],
        },
      },
      { $unwind: '$shop' },
      { $match: { 'shop.city': { $ne: '' } } },
      { $group: { _id: { customerId: '$customerId', city: '$shop.city' }, orders: { $sum: 1 } } },
    ];

    const rows = await this.orderModel
      .aggregate<{ _id: { customerId: Types.ObjectId; city: string }; orders: number }>(pipeline)
      .exec();

    const counts = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const customer = String(row._id.customerId);
      const key = cityKeyOf(row._id.city);
      const perCity = counts.get(customer) ?? new Map<string, number>();
      perCity.set(key, (perCity.get(key) ?? 0) + row.orders);
      counts.set(customer, perCity);
    }

    const cities = new Map<string, string>();
    for (const [customer, perCity] of counts) {
      const [top] = [...perCity].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'fr'));
      if (top) {
        cities.set(customer, cityLabelOf(top[0]));
      }
    }
    return cities;
  }
}
