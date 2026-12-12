/**
 * `GET /public/merchants/:slug` over real HTTP against a real MongoDB replica
 * set: a store's public impact page (`.claude/work/merchant-impact-social-proof.md`,
 * PR A), and `GET /public/merchants`, the addresses of every page the
 * website's sitemap lists (PR B).
 *
 * What must hold: the four visibility states (owner, 2026-11-23), customers
 * counted once each and published only from 50, people helped hidden with
 * them, the fund as items by who they help and never as money, testimonials
 * that only `APPROVED` reviews of 3 stars or more can reach, and the impact
 * read from each order's recorded `items.impact`.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/public/__tests__/public-merchant
 */
import { DonationGoalCategory, EstablishmentStatus, OfferStatus } from '@foodwaste/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import mongoose, { Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DonationPoolSnapshotSchema } from '../../donations/schemas/donation-pool-snapshot.schema';
import { UserDonationSchema } from '../../donations/schemas/user-donation.schema';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { PLATFORM_FOOD_SHARE } from '../../orders/utils/order-pricing.util';
import { ReviewSchema, ReviewStatus } from '../../reviews/schemas/review.schema';
import { FundLedgerService } from '../../sustainability/services/fund-ledger.service';
import { SustainabilityService } from '../../sustainability/services/sustainability.service';
import { PublicMerchantController } from '../public-merchant.controller';
import { PublicMerchantService } from '../public-merchant.service';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

type Json = Record<string, unknown>;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

describe('GET /public/merchants[/:slug] (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  const cache = new Map<string, string>();
  let snapshotModel: mongoose.Model<unknown>;

  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const sister = new Types.ObjectId(); // the same owner's other shop
  const small = new Types.ObjectId();
  const lapsed = new Types.ObjectId();
  const subscriptionSuspended = new Types.ObjectId();
  const safetySuspended = new Types.ObjectId();
  const pending = new Types.ObjectId();
  const inactive = new Types.ObjectId();
  const deleted = new Types.ObjectId();
  const noAddress = new Types.ObjectId();
  const later = new Date(Date.now() + 30 * DAY_MS);
  const earlier = new Date(Date.now() - 30 * DAY_MS);
  const october = new Date('2026-10-03T09:00:00+01:00');

  async function get(slug: string): Promise<{ status: number; data: Json; raw: string }> {
    const path = `/public/merchants/${slug}`;
    const res = await fetch(`${base}${path}`);
    if (res.status === 200) {
      await assertFetchContract('GET', path, res.clone());
    }
    const raw = await res.text();
    const json = JSON.parse(raw) as Json;
    return { status: res.status, data: json['data'] as Json, raw };
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `public_merchant_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const orderModel = connection.model('Order', OrderSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const userDonationModel = connection.model('UserDonation', UserDonationSchema);
    snapshotModel = connection.model('DonationPoolSnapshot', DonationPoolSnapshotSchema) as never;
    const offerModel = connection.model('Offer', OfferSchema);
    const reviewModel = connection.model('Review', ReviewSchema);

    const sustainability = Object.create(SustainabilityService.prototype) as SustainabilityService;
    Object.assign(sustainability, { orderModel });
    const service = new PublicMerchantService(
      establishmentModel as never,
      offerModel as never,
      reviewModel as never,
      sustainability,
      new FundLedgerService(
        userDonationModel as never,
        establishmentModel as never,
        snapshotModel as never,
      ),
      {
        // CacheService over Redis: shared, values round-trip through JSON,
        // whatever is set is stored (null too), and a stored null reads as a miss.
        get: async <T>(key: string): Promise<T | null> => {
          const hit = await Promise.resolve(cache.get(key));
          return hit === undefined ? null : (JSON.parse(hit) as T | null);
        },
        set: async (key: string, value: unknown): Promise<void> => {
          await Promise.resolve(cache.set(key, JSON.stringify(value)));
        },
      } as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [PublicMerchantController],
      providers: [{ provide: PublicMerchantService, useValue: service }],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    // ── Stores ────────────────────────────────────────────────────────────
    const store = (_id: Types.ObjectId, publicSlug: string, fields: Json = {}) => ({
      _id,
      ownerId: owner,
      name: 'Chez Ali',
      description: 'Boulangerie de quartier',
      type: 'bakery',
      address: { city: 'Tunis' },
      images: [
        'https://img/1',
        'https://img/2',
        'https://img/3',
        'https://img/4',
        'https://img/5',
        'https://img/6',
      ],
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'trial',
      trialEndsAt: later,
      averageRating: 4.26,
      totalReviews: 12,
      verifiedAt: october,
      createdAt: new Date('2026-09-20T09:00:00+01:00'),
      publicSlug,
      ...fields,
    });
    await establishmentModel.collection.insertMany([
      store(shop, 'chez-ali-tunis', { foundingPartnerAt: october }),
      store(sister, 'chez-ali-tunis-2'),
      store(small, 'small-shop', { verifiedAt: undefined, totalReviews: 0, averageRating: 0 }),
      store(lapsed, 'lapsed-shop', { trialEndsAt: earlier }),
      store(subscriptionSuspended, 'subscription-suspended', {
        status: EstablishmentStatus.SUSPENDED,
        isActive: false,
        tradingStop: {
          code: 'STORE_SUSPENDED',
          at: earlier,
          kind: 'subscription',
          cancelOpenOrders: true,
        },
      }),
      store(safetySuspended, 'safety-suspended', {
        status: EstablishmentStatus.SUSPENDED,
        isActive: false,
        tradingStop: {
          code: 'STORE_SUSPENDED',
          at: earlier,
          kind: 'safety',
          cancelOpenOrders: true,
        },
      }),
      store(pending, 'pending-shop', { status: EstablishmentStatus.PENDING }),
      store(inactive, 'inactive-shop', { status: EstablishmentStatus.INACTIVE, isActive: false }),
      store(deleted, 'deleted-shop', { isDeleted: true }),
      // Approved before addresses existed and not yet given one by the release step.
      store(noAddress, 'unused', { publicSlug: undefined }),
    ] as never[]);

    // ── Orders ────────────────────────────────────────────────────────────
    const moment = new Date(Date.now() - DAY_MS);
    const order = (
      establishmentId: Types.ObjectId,
      customerId: Types.ObjectId,
      extra: Json = {},
    ) => {
      const _id = new Types.ObjectId();
      return {
        _id,
        orderNumber: `ORD-${_id.toHexString().slice(-8)}`,
        merchantId: owner,
        establishmentId,
        customerId,
        status: OrderStatus.PICKED_UP,
        deliveryMode: 'pickup',
        isDeleted: false,
        items: [
          {
            offerId: new Types.ObjectId(),
            offerTitle: 'Panier',
            quantity: 1,
            impact: { kgPerUnit: 1, multiplier: 1, carbonPerKg: 2, waterPerKg: 100 },
          },
        ],
        pricing: { subtotal: 10, discountAmount: 10, deliveryFee: 0, total: 10 },
        pickupDetails: {
          pickupCode: _id.toHexString().slice(-6),
          qrCode: `QR-${_id.toHexString()}`,
        },
        pickedUpAt: moment,
        commission: {
          model: 'V2',
          kind: 'NORMAL',
          accrued: round3(10 * PLATFORM_FOOD_SHARE),
          settled: 0,
          merchantAmount: 10,
          dueBefore: 0,
          dueAfter: 0,
          appliedAt: moment,
        },
        createdAt: moment,
        ...extra,
      };
    };
    const customers = Array.from({ length: 50 }, () => new Types.ObjectId());
    const regular = customers[0] as Types.ObjectId;
    await orderModel.collection.insertMany([
      // 50 distinct customers; the first one came back four more times.
      ...customers.map(c => order(shop, c)),
      ...Array.from({ length: 4 }, () => order(shop, regular)),
      // One heavier line: 1.2 kg x 2, its own CO2 and water.
      order(shop, regular, {
        items: [
          {
            offerId: new Types.ObjectId(),
            offerTitle: 'Gros panier',
            quantity: 2,
            impact: { kgPerUnit: 1.2, multiplier: 1, carbonPerKg: 3, waterPerKg: 200 },
          },
        ],
      }),
      // Refunded and not picked up: neither a customer nor food saved.
      order(shop, new Types.ObjectId(), { status: OrderStatus.REFUNDED }),
      // Still with the driver (collected from the store): not yet served.
      order(shop, new Types.ObjectId(), {
        status: OrderStatus.OUT_FOR_DELIVERY,
        deliveryMode: 'delivery',
        driverPickedUpAt: moment,
      }),
      // The sister shop's customers are not this shop's.
      order(sister, new Types.ObjectId()),
      // The small shop: 49 customers, one short of the floor.
      ...Array.from({ length: 49 }, () => order(small, new Types.ObjectId())),
    ] as never[]);

    // ── Fund: this shop's donations, by the goal funded ──────────────────
    const donation = (
      establishmentId: Types.ObjectId,
      category: DonationGoalCategory,
      amount: number,
      extra: Json = {},
    ) => ({
      _id: new Types.ObjectId(),
      userId: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      donationPoolId: new Types.ObjectId(),
      merchantId: owner,
      establishmentId,
      goalCategoryAtContribution: category,
      amount,
      currency: 'TND',
      contributedAt: moment,
      isAnonymous: false,
      badgesEarned: [],
      moneySaved: 0,
      isDeleted: false,
      reversedAt: null,
      ...extra,
    });
    await userDonationModel.collection.insertMany([
      donation(shop, DonationGoalCategory.TSHIRTS, 25), // 2 t-shirts (10 TND each)
      donation(shop, DonationGoalCategory.CHILDREN_STUDIES, 24.99), // 0 kits: never rounded up
      donation(shop, DonationGoalCategory.MEDICINE, 11), // 2 medicine packs (5 TND each)
      donation(shop, DonationGoalCategory.SHOES, 40, { reversedAt: new Date() }), // refunded
      // Allocated by the sequence rule across two goals: 5 TND of t-shirts
      // (with the 25 above, 3 t-shirts) and 20 TND of trousers (1 pair at 15),
      // not 25 TND of t-shirts.
      donation(shop, DonationGoalCategory.TSHIRTS, 25, {
        allocation: 'AUTO',
        allocations: [
          { poolId: new Types.ObjectId(), category: DonationGoalCategory.TSHIRTS, amount: 5 },
          { poolId: new Types.ObjectId(), category: DonationGoalCategory.PANTS, amount: 20 },
        ],
      }),
      // Still waiting for its customer's choice: under no goal yet.
      donation(shop, DonationGoalCategory.TSHIRTS, 100, {
        allocation: 'PENDING',
        choiceDeadline: moment,
        donationPoolId: undefined,
        goalCategoryAtContribution: undefined,
      }),
      donation(sister, DonationGoalCategory.PANTS, 45), // the other shop's
    ] as never[]);

    // ── Offers ────────────────────────────────────────────────────────────
    const offer = (establishmentId: Types.ObjectId, extra: Json = {}) => ({
      _id: new Types.ObjectId(),
      establishmentId,
      merchantId: owner,
      title: 'Panier',
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      totalQuantity: 5,
      reservedQuantity: 1,
      soldQuantity: 1,
      availableFrom: earlier,
      availableUntil: later,
      ...extra,
    });
    await offerModel.collection.insertMany([
      offer(shop),
      offer(shop, { soldQuantity: 4 }), // none left
      offer(shop, { availableUntil: earlier }), // ended
      offer(shop, { status: OfferStatus.DRAFT }),
      offer(shop, { isDeleted: true }),
      offer(lapsed), // on sale, but the store's trial ended
    ] as never[]);

    // ── Reviews and their authors ─────────────────────────────────────────
    const user = (firstName: string, lastName: string, status = 'active') => ({
      _id: new Types.ObjectId(),
      firstName,
      lastName,
      email: `${new Types.ObjectId().toHexString()}@test.tn`,
      status,
    });
    const yassine = user('Yassine Amine', 'Ben Salah');
    const salma = user('Salma', '');
    const emailName = user('someone@mail.tn', 'X');
    const suspendedUser = user('Hidden', 'User', 'suspended');
    const other = user('Other', 'Reviewer');
    await connection
      .collection('users')
      .insertMany([yassine, salma, emailName, suspendedUser, other]);
    const review = (
      reviewer: { _id: Types.ObjectId },
      overallRating: number,
      extra: Json = {},
    ) => ({
      _id: new Types.ObjectId(),
      reviewerId: reviewer._id,
      establishmentId: shop,
      orderId: new Types.ObjectId(),
      type: 'establishment',
      overallRating,
      status: ReviewStatus.APPROVED,
      isVerifiedPurchase: false,
      isDeleted: false,
      tags: [],
      createdAt: new Date(Date.now() - 10 * DAY_MS),
      ...extra,
    });
    await reviewModel.collection.insertMany([
      review(yassine, 4, { isVerifiedPurchase: true, tags: ['great_value'] }),
      review(salma, 3, { comment: '  Très bon pain  ' }),
      review(emailName, 5, { createdAt: new Date(Date.now() - 20 * DAY_MS) }),
      review(other, 5, { createdAt: new Date(Date.now() - 30 * DAY_MS) }), // fourth: cut by the cap
      review(other, 2, { isVerifiedPurchase: true, comment: 'Bof' }), // under 3 stars
      review(suspendedUser, 5, { isVerifiedPurchase: true, comment: 'Hidden' }),
      ...[
        ReviewStatus.PENDING,
        ReviewStatus.FLAGGED,
        ReviewStatus.SPAM,
        ReviewStatus.HIDDEN,
        ReviewStatus.REJECTED,
      ].map(status =>
        review(other, 5, { status, isVerifiedPurchase: true, comment: `LEAK ${status}` }),
      ),
      review(other, 5, { isDeleted: true, isVerifiedPurchase: true, comment: 'LEAK deleted' }),
      review(other, 5, {
        establishmentId: sister,
        isVerifiedPurchase: true,
        comment: 'LEAK sister',
      }),
      // The sister shop: its best-ranked dozen are by a reviewer no longer active.
      ...Array.from({ length: 12 }, (_, n) =>
        review(suspendedUser, 5, {
          establishmentId: sister,
          isVerifiedPurchase: true,
          comment: `Gone ${n}`,
          createdAt: new Date(Date.now() - DAY_MS),
        }),
      ),
    ] as never[]);
  }, 60_000);

  beforeEach(() => {
    cache.clear();
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  describe('a trading store', () => {
    let page: Json;
    let raw: string;

    beforeAll(async () => {
      const res = await get('chez-ali-tunis');
      expect(res.status).toBe(200);
      page = res.data;
      raw = res.raw;
    });

    it('shows who it is, its rating, its partner month and Founding Partner', () => {
      expect(page).toMatchObject({
        slug: 'chez-ali-tunis',
        name: 'Chez Ali',
        type: 'bakery',
        city: 'Tunis',
        rating: { average: 4.3, count: 12 },
        partnerSince: '2026-10',
        foundingPartner: true,
        trading: true,
      });
      expect(page['images']).toHaveLength(5);
    });

    it('counts each customer once: 50 people, one of them with six orders', () => {
      expect(page['customersServed']).toBe(50);
    });

    it('people helped = customers + items funded', () => {
      expect(page['peopleHelped']).toBe(56);
    });

    it('shows the fund as items by who they help, never as money', () => {
      expect(page['fund']).toEqual({
        totalItems: 6,
        children: [
          { category: DonationGoalCategory.TSHIRTS, count: 3 },
          { category: DonationGoalCategory.PANTS, count: 1 },
        ],
        elderly: [{ category: DonationGoalCategory.MEDICINE, count: 2 }],
      });
      expect(raw).not.toMatch(/amountTnd|totalTnd|"amount"/);
    });

    it('reads the impact from each line recorded weight', () => {
      // 54 lines of 1 kg + one line of 1.2 kg x 2 = 56.4 kg; CO2 54 x 2 + 2.4 x 3;
      // water 54 x 100 + 2.4 x 200. Meals 56.4 kg / 420 g; trees 115.2 / 22 kg.
      expect(page['impact']).toEqual({
        bagsSaved: 56,
        mealsRecovered: 134,
        foodKg: 56.4,
        co2Kg: 115.2,
        waterLitres: 5880,
        treeYears: 5.24,
      });
    });

    it('shows the tier its bags reached', () => {
      // 56 bags: past 50, short of 150.
      expect(page['tier']).toBe('EcoActeur');
    });

    it('counts only the offers on sale now', () => {
      expect(page['liveOffers']).toBe(1);
    });

    it('highlights 3 approved reviews of 3 stars or more, verified first, then words', () => {
      expect(page['testimonials']).toEqual([
        expect.objectContaining({
          name: 'Yassine B.',
          rating: 4,
          tags: ['great_value'],
          comment: null,
        }),
        expect.objectContaining({ name: 'Salma', rating: 3, comment: 'Très bon pain' }),
        expect.objectContaining({ name: null, rating: 5 }),
      ]);
    });

    it('no held-back, low, deleted or other-shop review and no reviewer contact can reach it', () => {
      expect(raw).not.toMatch(/LEAK|Hidden|Bof|@test\.tn|someone@mail|Ben Salah/);
    });
  });

  it('counts the fund at the price the admin set for each goal', async () => {
    // Medicine made 2.5 TND (default 5), trousers 10 (default 15).
    await snapshotModel.collection.insertMany([
      { category: DonationGoalCategory.MEDICINE, itemPrice: 2.5, targetCount: 100 },
      { category: DonationGoalCategory.PANTS, itemPrice: 10, targetCount: 100 },
    ]);
    try {
      const { status, data } = await get('chez-ali-tunis');

      expect(status).toBe(200);
      // 11 TND of medicine: 4 packs; 20 TND of trousers: 2 pairs; t-shirts 3 at their default.
      expect(data['fund']).toEqual({
        totalItems: 9,
        children: [
          { category: DonationGoalCategory.TSHIRTS, count: 3 },
          { category: DonationGoalCategory.PANTS, count: 2 },
        ],
        elderly: [{ category: DonationGoalCategory.MEDICINE, count: 4 }],
      });
    } finally {
      await snapshotModel.collection.deleteMany({});
    }
  });

  it('a store under the floor publishes neither customers nor people helped', async () => {
    const { status, data } = await get('small-shop');
    expect(status).toBe(200);
    expect(data['customersServed']).toBeNull();
    expect(data['peopleHelped']).toBeNull();
    expect(data['rating']).toBeNull();
    expect(data['foundingPartner']).toBe(false);
    expect(data['testimonials']).toEqual([]);
    // Approved by a status change, so no verifiedAt: the sign-up month.
    expect(data['partnerSince']).toBe('2026-09');
    expect(data['tier']).toBe('Apprenti');
  });

  it('finds the active reviewers below any number of inactive ones', async () => {
    const { status, data } = await get('chez-ali-tunis-2');
    expect(status).toBe(200);
    expect(data['testimonials']).toEqual([
      expect.objectContaining({ name: 'Other R.', rating: 5, comment: 'LEAK sister' }),
    ]);
  });

  it.each([
    ['a store whose trial ended', 'lapsed-shop'],
    ['an admin suspension of kind subscription', 'subscription-suspended'],
  ])('%s keeps its page, without offers', async (_l, slug) => {
    const { status, data } = await get(slug);
    expect(status).toBe(200);
    expect(data['trading']).toBe(false);
    expect(data['liveOffers']).toBe(0);
  });

  it.each([
    ['a store suspended for safety', 'safety-suspended'],
    ['a pending store', 'pending-shop'],
    ['a closed store', 'inactive-shop'],
    ['an unknown address', 'nobody-here'],
    ['an address that cannot exist', 'Chez%20Ali'],
  ])('%s is a 404, and leaves nothing in the cache', async (_l, slug) => {
    const { status } = await get(slug);
    expect(status).toBe(404);
    // Each probed address would otherwise hold a key for the whole TTL.
    expect([...cache.keys()]).toEqual([]);
  });

  describe('the list of addresses', () => {
    async function list(): Promise<{ status: number; data: Json }> {
      const path = '/public/merchants';
      const res = await fetch(`${base}${path}`);
      if (res.status === 200) {
        await assertFetchContract('GET', path, res.clone());
      }
      const json = (await res.json()) as Json;
      return { status: res.status, data: json['data'] as Json };
    }

    it('lists every store whose page shows, the lapsed ones too, in address order', async () => {
      const { status, data } = await list();
      expect(status).toBe(200);
      expect(data).toEqual({
        slugs: [
          'chez-ali-tunis',
          'chez-ali-tunis-2',
          'lapsed-shop',
          'small-shop',
          'subscription-suspended',
        ],
      });
    });

    it('never lists a page that answers 404', async () => {
      const { data } = await list();
      for (const slug of data['slugs'] as string[]) {
        expect((await get(slug)).status).toBe(200);
      }
      for (const hidden of ['safety-suspended', 'pending-shop', 'inactive-shop', 'deleted-shop']) {
        expect((await get(hidden)).status).toBe(404);
        expect(data['slugs']).not.toContain(hidden);
      }
    });

    it('serves the cached list to the next caller without reading again', async () => {
      const first = await list();
      await connection
        .collection('establishments')
        .updateOne({ _id: pending }, { $set: { status: EstablishmentStatus.ACTIVE } });

      const second = await list();

      expect(second.data).toEqual(first.data);
      await connection
        .collection('establishments')
        .updateOne({ _id: pending }, { $set: { status: EstablishmentStatus.PENDING } });
    });
  });

  it('serves the cached page to the next caller without reading again', async () => {
    const first = await get('chez-ali-tunis');
    await connection
      .collection('establishments')
      .updateOne({ _id: shop }, { $set: { name: 'Renamed' } });

    const second = await get('chez-ali-tunis');

    expect(second.data['name']).toBe(first.data['name']);
    await connection
      .collection('establishments')
      .updateOne({ _id: shop }, { $set: { name: 'Chez Ali' } });
  });
});
