/**
 * The pricing figures read what buyers paid (`.claude/work/dynamic-pricing.md`,
 * owner 2026-12-06), against a real MongoDB replica set: a dynamic offer's
 * stored price is only its last level, so the merchant stats, the zone
 * comparison and the admin revenue figure each read its orders
 * (`paidPriceStages`). An offer whose price never moves keeps its own price,
 * whatever its orders say.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/pricing-paid-price
 */
import { EstablishmentType, OrderStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OfferManagementService } from '../../admin/services/offer-management.service';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const CITY = 'Bizerte';

describe('Pricing figures read what buyers paid (real MongoDB)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let service: OffersService;
  let admin: OfferManagementService;

  const merchantId = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const peerOwner = new Types.ObjectId();
  const peerShop = new Types.ObjectId();
  const dayStart = new Date(Date.now() - 2 * DAY_MS);
  const dayEnd = new Date(dayStart.getTime() + 6 * 60 * 60 * 1000);
  const during = (minutes: number) => new Date(dayStart.getTime() + minutes * 60_000);

  const offer = (extra: Record<string, unknown>) => ({
    _id: new Types.ObjectId(),
    title: 'Paid price fixture bag',
    description: 'A fixture offer for the paid price integration suite.',
    type: 'surprise_bag',
    reservedQuantity: 0,
    isDeleted: false,
    availableFrom: dayStart,
    availableUntil: dayEnd,
    createdAt: dayStart,
    updatedAt: dayStart,
    ...extra,
  });
  const pricing = (originalPrice: number, discountedPrice: number) => ({
    originalPrice,
    discountedPrice,
    discountPercentage: Math.round((1 - discountedPrice / originalPrice) * 100),
    currency: 'TND',
  });
  const order = (
    establishmentId: Types.ObjectId,
    offerId: Types.ObjectId,
    quantity: number,
    unitPrice: number,
    status: OrderStatus,
    createdAt: Date,
  ) => ({
    _id: new Types.ObjectId(),
    establishmentId,
    status,
    createdAt,
    items: [{ offerId, quantity, unitPrice, totalPrice: quantity * unitPrice }],
  });

  // The merchant's dynamic bag: 12.000, started at 6.000, now at its last level 4.000.
  // Two bags sold at 6.000 and one at 4.000: 16.000 / 3 bags = 5.333 paid a bag.
  const dynamicOffer = offer({
    merchantId,
    establishmentId: shop,
    status: OfferStatus.SOLD_OUT,
    pricing: pricing(12, 4),
    totalQuantity: 3,
    soldQuantity: 3,
    dynamicPricing: {
      startPrice: 6,
      deepestDiscount: 70,
      levels: [6, 5.5, 5, 4.5, 4],
      level: 4,
      checkpoint: 4,
    },
  });
  // A fixed-price bag of the same shop at 6.000; an order says 9.000 (a stale copy): ignored.
  const fixedOffer = offer({
    merchantId,
    establishmentId: shop,
    status: OfferStatus.SOLD_OUT,
    pricing: pricing(12, 6),
    totalQuantity: 2,
    soldQuantity: 2,
  });
  // The peer's dynamic bag, not sold yet: it counts at its current price.
  const peerDynamicUnsold = offer({
    merchantId: peerOwner,
    establishmentId: peerShop,
    status: OfferStatus.ACTIVE,
    pricing: pricing(10, 3),
    totalQuantity: 5,
    soldQuantity: 0,
    dynamicPricing: {
      startPrice: 5,
      deepestDiscount: 70,
      levels: [5, 4.5, 4, 3.5, 3],
      level: 4,
      checkpoint: 4,
    },
  });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `paid_price_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    await connection.collection('establishments').insertMany([
      { _id: shop, ownerId: merchantId, address: { city: CITY }, type: EstablishmentType.BAKERY },
      {
        _id: peerShop,
        ownerId: peerOwner,
        address: { city: CITY },
        type: EstablishmentType.BAKERY,
      },
    ]);
    await offerModel.collection.insertMany([
      dynamicOffer,
      fixedOffer,
      peerDynamicUnsold,
    ] as never[]);
    await connection.collection('orders').insertMany([
      order(shop, dynamicOffer._id, 2, 6, OrderStatus.PICKED_UP, during(30)),
      order(shop, dynamicOffer._id, 1, 4, OrderStatus.CONFIRMED, during(300)),
      // Cancelled: paid nothing, counts for nothing.
      order(shop, dynamicOffer._id, 1, 6, OrderStatus.CANCELLED, during(40)),
      // No status, or one no order can have: not known to be paid, counts for nothing.
      { ...order(shop, dynamicOffer._id, 3, 1, OrderStatus.PICKED_UP, during(50)), status: null },
      { ...order(shop, dynamicOffer._id, 3, 1, OrderStatus.PICKED_UP, during(55)), status: 'lost' },
      // Another day's order of the same shop: outside the offer's window.
      order(
        shop,
        dynamicOffer._id,
        5,
        1,
        OrderStatus.PICKED_UP,
        new Date(dayEnd.getTime() + DAY_MS),
      ),
      order(shop, fixedOffer._id, 2, 9, OrderStatus.PICKED_UP, during(60)),
    ] as never[]);

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, { offerModel });
    admin = Object.create(OfferManagementService.prototype) as OfferManagementService;
    Object.assign(admin, { offerModel });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  const point = { _id: shop, address: { city: CITY }, type: EstablishmentType.BAKERY } as never;

  it('averages each dynamic offer at what its orders paid, and a fixed one at its own price', async () => {
    const { merchantStats } = await service.getPricingSuggestions(merchantId.toString(), point);
    // (5.333 + 6.000) / 2 = 5.667, shown to the tenth.
    expect(merchantStats.avgDiscountedPrice).toBe(5.7);
    // Discounts: 55.6 % paid on the dynamic bag, 50 % on the fixed one.
    expect(merchantStats.avgDiscountPercent).toBe(53);
  });

  it('a dynamic offer with nothing sold counts at its current price', async () => {
    const peerPoint = {
      _id: peerShop,
      address: { city: CITY },
      type: EstablishmentType.BAKERY,
    } as never;
    const { merchantStats } = await service.getPricingSuggestions(peerOwner.toString(), peerPoint);
    expect(merchantStats.avgDiscountedPrice).toBe(3);
  });

  it('compares against peers at what their buyers paid', async () => {
    // The peer's only offer is the dynamic one with nothing sold: 3.000 (city scope, one peer).
    const { zoneStats } = await service.getPricingSuggestions(merchantId.toString(), point);
    expect(zoneStats).toMatchObject({ avgDiscountedPrice: 3, scope: 'city', totalMerchants: 1 });
    // The merchant seen from the peer: (5.333 + 6.000) / 2.
    const peerPoint = {
      _id: peerShop,
      address: { city: CITY },
      type: EstablishmentType.BAKERY,
    } as never;
    const fromPeer = await service.getPricingSuggestions(peerOwner.toString(), peerPoint);
    expect(fromPeer.zoneStats.avgDiscountedPrice).toBe(5.7);
  });

  it('anchors the own-history range on what sold-out bags were paid, not on their last level', async () => {
    // A third merchant with three sold-out bags, in another city: the suggestion
    // reads its own history once it holds three sold-out offers.
    const historyOwner = new Types.ObjectId();
    const historyShop = new Types.ObjectId();
    // Both end the day at their last level, 4.000; their orders say what was paid.
    const dynamicSoldOut = () =>
      offer({
        merchantId: historyOwner,
        establishmentId: historyShop,
        status: OfferStatus.SOLD_OUT,
        pricing: pricing(12, 4),
        totalQuantity: 1,
        soldQuantity: 1,
        dynamicPricing: {
          startPrice: 8,
          deepestDiscount: 70,
          levels: [8, 7, 6, 5, 4],
          level: 4,
          checkpoint: 4,
        },
      });
    const soldAt7 = dynamicSoldOut();
    const soldAt8 = dynamicSoldOut();
    const fixedAt6 = offer({
      merchantId: historyOwner,
      establishmentId: historyShop,
      status: OfferStatus.SOLD_OUT,
      pricing: pricing(12, 6),
      totalQuantity: 1,
      soldQuantity: 1,
    });
    const historyOffers = [soldAt7, soldAt8, fixedAt6];
    await offerModel.collection.insertMany(historyOffers as never[]);
    const historyOrders = [
      order(historyShop, soldAt7._id, 1, 7, OrderStatus.PICKED_UP, during(20)),
      order(historyShop, soldAt8._id, 1, 8, OrderStatus.PICKED_UP, during(10)),
    ];
    await connection.collection('orders').insertMany(historyOrders as never[]);
    try {
      const historyPoint = {
        _id: historyShop,
        address: { city: 'Nabeul' },
        type: EstablishmentType.BAKERY,
      } as never;
      const { suggestedPriceRange } = await service.getPricingSuggestions(
        historyOwner.toString(),
        historyPoint,
      );
      // Paid (7 + 8 + 6) / 3 = 7.000: 90 % to 110 %. Their last levels would give 4.667.
      expect(suggestedPriceRange).toEqual({
        min: 6.3,
        max: 7.7,
        currency: 'TND',
        basis: 'own_history',
      });
    } finally {
      await offerModel.collection.deleteMany({ _id: { $in: historyOffers.map(o => o._id) } });
      await connection
        .collection('orders')
        .deleteMany({ _id: { $in: historyOrders.map(o => o._id) } });
    }
  });

  it('counts the revenue of a dynamic offer at what was paid, not at its last level', async () => {
    const stats = (await admin.getStats()) as unknown as { totalRevenueSaved: number };
    // Dynamic 3 x 5.333 = 16.000, fixed 2 x 6.000 = 12.000, unsold 0.
    expect(stats.totalRevenueSaved).toBeCloseTo(28, 6);
  });

  it('averages the admin discount at what was paid, not at the last level', async () => {
    const stats = await admin.getStats();
    // Paid: dynamic (12 - 5.333) / 12 = 55.6 %, fixed 50 %, the unsold dynamic one at its
    // current 70 %: 58.5 %. The stored discounts (67, 50, 70) would give 62.3 %.
    expect(stats.avgDiscountPercentage).toBe(58.5);
  });
});
