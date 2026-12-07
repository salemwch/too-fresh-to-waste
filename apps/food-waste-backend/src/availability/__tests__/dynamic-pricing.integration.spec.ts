/**
 * Dynamic pricing of daily Surprise Bags (`.claude/work/dynamic-pricing.md`)
 * against a real MongoDB replica set: the real publication
 * (`DailyBagsService.publish` -> `OffersService.publishFromListing`), the real
 * sweep (`DynamicPricingService.run`) and its guarded write
 * (`OffersService.writeDynamicPricingStep`), the real price edit
 * (`OffersService.update`) and new total (`setListingOfferTotal`), and the
 * real order-item builder that copies an offer's price into an order
 * (`OrdersService.validateAndBuildOrderItems`). Only `Date` is frozen, at a
 * chosen time of a Tunis day; the driver's timers run.
 *
 * The bag: worth 20.000, sold at 8.000 (60 % off), deepest 80 % off. Levels
 * 8.000, 7.000, 6.000, 5.000, 4.000. Published at 18:30 with the pickup
 * ending 21:00: a fifth is 30 minutes, judged at 19:00, 19:30, 20:00, 20:30.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/dynamic-pricing
 */
import { discountPercentOf, isOfferDiscountAllowed, UserRole } from '@foodwaste/shared';
import { HttpException } from '@nestjs/common';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FeatureFlag } from '../../app-config/feature-flags';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { UpdateOfferDto } from '../../offers/DTO/update-offer.dto';
import { OffersService } from '../../offers/offers.service';
import {
  ListingOfferEvent,
  ListingOfferEventSchema,
  type ListingOfferEventDocument,
} from '../../offers/schemas/listing-offer-event.schema';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import { BagListingsService } from '../bag-listings.service';
import { DailyBagsService } from '../daily-bags.service';
import { DynamicPricingService } from '../dynamic-pricing.service';
import {
  BagListing,
  BagListingSchema,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import {
  DailyAvailability,
  DailyAvailabilitySchema,
  type DailyAvailabilityDocument,
} from '../schemas/daily-availability.schema';
import { WEEKDAYS } from '../utils/bag-listing-setup.util';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

/** Wednesday in Tunis. */
const TODAY = '2026-12-02';

const tunis = (hhmm: string): Date =>
  DateTime.fromISO(`${TODAY}T${hhmm}`, { zone: 'Africa/Tunis' }).toJSDate();

/** Only Date moves: the driver's timers must keep running. */
const clockAt = (hhmm: string): void => {
  jest.useFakeTimers({
    now: tunis(hhmm),
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
};

const WEEK: Json = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

/** The error code a call was refused with; fails when it was not refused. */
async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    if (error instanceof HttpException) {
      return (error.getResponse() as { code?: unknown }).code;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('Dynamic pricing of daily Surprise Bags (real MongoDB)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let listingModel: Model<BagListingDocument>;
  let dayModel: Model<DailyAvailabilityDocument>;
  let eventModel: Model<ListingOfferEventDocument>;
  let flags: Record<string, string> = {};
  let listings: BagListingsService;
  let dailyBags: DailyBagsService;
  let offersService: OffersService;
  let pricing: DynamicPricingService;
  let orders: OrdersService;
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);

  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const OWNER = { userId: owner.toHexString(), role: UserRole.MERCHANT };

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `dynamic_pricing_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      // Unbuffered: the tests move `Date` (see daily-bags.integration.spec.ts).
      bufferCommands: false,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    listingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    dayModel = connection.model(
      DailyAvailability.name,
      DailyAvailabilitySchema,
    ) as unknown as Model<DailyAvailabilityDocument>;
    eventModel = connection.model(
      ListingOfferEvent.name,
      ListingOfferEventSchema,
    ) as unknown as Model<ListingOfferEventDocument>;
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
      eventModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const configService = { get: (key: string, fallback?: unknown) => flags[key] ?? fallback };
    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, {
      establishmentModel,
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });
    listings = Object.create(BagListingsService.prototype) as BagListingsService;
    Object.assign(listings, {
      bagListingModel: listingModel,
      establishmentsService,
      configService,
    });
    offersService = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offersService, {
      offerModel,
      listingEventModel: eventModel,
      dayModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });
    Object.assign(listings, { offersService });
    dailyBags = Object.create(DailyBagsService.prototype) as DailyBagsService;
    Object.assign(dailyBags, {
      dayModel,
      bagListingModel: listingModel,
      offerModel,
      listings,
      offersService,
    });
    pricing = Object.create(DynamicPricingService.prototype) as DynamicPricingService;
    Object.assign(pricing, {
      offerModel,
      offersService,
      configService,
      // The notice itself: dynamic-pricing-notice.integration.spec.ts (real engine).
      priceReducedNotice: { planForOffer: jest.fn().mockResolvedValue({ planned: 0 }) },
      logger: noop(),
    });
    orders = Object.create(OrdersService.prototype) as OrdersService;
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    jest.useRealTimers();
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'true' };
    invalidateNamespace.mockClear();
    for (const m of [offerModel, establishmentModel, listingModel, dayModel, eventModel]) {
      await (m as unknown as Model<never>).collection.deleteMany({});
    }
    await establishmentModel.collection.insertOne({
      _id: shop,
      ownerId: owner,
      name: 'Boulangerie Ali',
      type: 'bakery',
      phoneNumber: '+21671000000',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      subscriptionExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);
  });

  /** A complete bag, pickup 19:00-21:00, eight a day, dynamic pricing as given. */
  async function bag(
    dynamicPricing: Json | null = { enabled: true, deepestDiscount: 80 },
    price: { originalPrice: number; discountedPrice: number } = {
      originalPrice: 20,
      discountedPrice: 8,
    },
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await listingModel.collection.insertOne({
      _id,
      establishmentId: shop,
      name: 'Panier du soir',
      description: 'Viennoiseries et pains invendus de la journee.',
      categories: ['bakery'],
      pricing: {
        ...price,
        discountPercentage: discountPercentOf(price.originalPrice, price.discountedPrice),
        currency: 'TND',
      },
      valuePromise: {
        originalPrice: price.originalPrice,
        acceptedAt: new Date(),
        acceptedBy: owner,
      },
      pickupWindow: { start: '19:00', end: '21:00' },
      saleTime: '18:30',
      weekly: WEEK,
      autoPublish: false,
      status: 'active',
      isDefault: false,
      revision: 0,
      ...(dynamicPricing && { dynamicPricing }),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    return _id;
  }

  /** Puts today's bags on sale at 18:30; the offer's id. */
  async function publishAt1830(listingId: Types.ObjectId): Promise<Types.ObjectId> {
    clockAt('18:30');
    await dailyBags.publish(listingId.toHexString(), OWNER);
    const offer = await offerModel.findOne({ listingId }).select('_id').lean().exec();
    if (!offer) {
      throw new Error('not published');
    }
    return offer._id as Types.ObjectId;
  }

  async function offerNow(id: Types.ObjectId) {
    const offer = await offerModel
      .findById(id)
      .select('pricing dynamicPricing totalQuantity')
      .lean<{
        pricing: { originalPrice: number; discountedPrice: number; discountPercentage: number };
        dynamicPricing?: {
          startPrice: number;
          levels: number[];
          level: number;
          checkpoint: number;
          stoppedAt?: Date;
        };
        totalQuantity: number;
      }>()
      .exec();
    if (!offer) {
      throw new Error('offer gone');
    }
    return offer;
  }

  async function sweepAt(hhmm: string) {
    clockAt(hhmm);
    const done = await pricing.run(new Date());
    return done;
  }

  /** The stock as stored now, as a sweep that read the offer this instant would pass it. */
  const stockOf = async (id: Types.ObjectId) => {
    const offer = await offerModel.collection.findOne({ _id: id });
    return {
      totalQuantity: offer?.['totalQuantity'] as number,
      reservedQuantity: offer?.['reservedQuantity'] as number | undefined,
      soldQuantity: offer?.['soldQuantity'] as number | undefined,
    };
  };

  const book = async (id: Types.ObjectId, reserved: number): Promise<void> => {
    await offerModel.collection.updateOne({ _id: id }, { $set: { reservedQuantity: reserved } });
  };

  describe('publication', () => {
    it("copies the bag's five levels onto the day offer, starting at the bag's own price", async () => {
      const id = await publishAt1830(await bag());
      const offer = await offerNow(id);
      expect(offer.pricing.discountedPrice).toBe(8);
      expect(offer.dynamicPricing).toEqual({
        startPrice: 8,
        deepestDiscount: 80,
        levels: [8, 7, 6, 5, 4],
        level: 0,
        checkpoint: 0,
      });
    });

    it.each([
      ['off', { enabled: false, deepestDiscount: 80 }],
      ['never set', null],
    ])('a bag with dynamic pricing %s sells at its own price all day', async (_label, setting) => {
      const id = await publishAt1830(await bag(setting));
      expect((await offerNow(id)).dynamicPricing).toBeUndefined();
      await sweepAt('20:45');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
    });
  });

  describe('the sweep', () => {
    it('steps one level at each fifth while behind pace, and the price never rises', async () => {
      const id = await publishAt1830(await bag());
      const seen: number[] = [8];
      for (const at of ['19:00', '19:30', '20:00', '20:30', '20:59']) {
        await sweepAt(at);
        seen.push((await offerNow(id)).pricing.discountedPrice);
      }
      // 20:59 is still the fourth fifth: nothing more.
      expect(seen).toEqual([8, 7, 6, 5, 4, 4]);
      seen.slice(1).forEach((price, i) => {
        expect(price).toBeLessThanOrEqual(seen[i] ?? Infinity);
      });
      const offer = await offerNow(id);
      expect(offer.dynamicPricing).toMatchObject({ level: 4, checkpoint: 4 });
      expect(offer.pricing.discountPercentage).toBe(80);
    });

    it('judges nothing before the first fifth, nor after the pickup ends', async () => {
      const id = await publishAt1830(await bag());
      expect(await sweepAt('18:59')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect(await sweepAt('21:00')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 0, checkpoint: 0 });
    });

    it('a bag on pace keeps its price, and the fifth is not judged again', async () => {
      const id = await publishAt1830(await bag());
      // 8 x 1/5 = 1.6: two booked is on pace.
      await book(id, 2);
      expect(await sweepAt('19:00')).toEqual({ judged: 1, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 0, checkpoint: 1 });
      // Falling behind later in the same fifth changes nothing until the next fifth.
      await book(id, 0);
      expect(await sweepAt('19:20')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
      // One booked at the second fifth is behind (8 x 2/5 = 3.2).
      await book(id, 1);
      await sweepAt('19:30');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7);
    });

    it('two sweeps judging the same fifth at once step once', async () => {
      const id = await publishAt1830(await bag());
      clockAt('19:00');
      const runs = await Promise.all([pricing.run(new Date()), pricing.run(new Date())]);
      expect(runs.map(r => r.lowered).sort()).toEqual([0, 1]);
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7);
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 1, checkpoint: 1 });
    });

    it('a judgement read before another sweep wrote is refused, even when a held level keeps the price', async () => {
      // 10.000 from 5.990 (40 %) to 41 %: level 1 is held at 5.990, level 2 is 5.950.
      const id = await publishAt1830(
        await bag(
          { enabled: true, deepestDiscount: 41 },
          { originalPrice: 10, discountedPrice: 5.99 },
        ),
      );
      expect((await offerNow(id)).dynamicPricing?.levels).toEqual([5.99, 5.99, 5.95, 5.95, 5.9]);
      invalidateNamespace.mockClear();
      await sweepAt('19:00');
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 1, checkpoint: 1 });
      // The level moved, the price did not: the cards are still right, nothing purged.
      expect(invalidateNamespace).not.toHaveBeenCalled();
      // A sweep that read the offer at level 0 judges the second fifth one level down, to 1:
      // the same price as now, but not the offer it read.
      const stale = await offersService.writeDynamicPricingStep(
        id,
        { level: 0, checkpoint: 0, price: 5.99, stock: await stockOf(id) },
        { level: 1, checkpoint: 2, price: 5.99, originalPrice: 10 },
      );
      expect(stale).toBe(false);
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 1, checkpoint: 1 });
    });

    it('a slow sweep never moves the judged fifth back, so no fifth is judged twice', async () => {
      const id = await publishAt1830(await bag());
      await book(id, 4);
      await sweepAt('19:30');
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 0, checkpoint: 2 });
      // A sweep that read the offer before that, at the first fifth, on pace.
      const stale = await offersService.writeDynamicPricingStep(
        id,
        { level: 0, checkpoint: 0, price: 8, stock: await stockOf(id) },
        { level: 0, checkpoint: 1, price: 8, originalPrice: 20 },
      );
      expect(stale).toBe(false);
      expect((await offerNow(id)).dynamicPricing).toMatchObject({ level: 0, checkpoint: 2 });
    });

    it('a booking landing between the read and the write fails the step: the next run judges again', async () => {
      const id = await publishAt1830(await bag());
      const judged = await stockOf(id);
      // Judged behind pace with nothing booked; meanwhile 2 bags are booked (on pace).
      await book(id, 2);
      clockAt('19:00');
      const written = await offersService.writeDynamicPricingStep(
        id,
        { level: 0, checkpoint: 0, price: 8, stock: judged },
        { level: 1, checkpoint: 1, price: 7, originalPrice: 20 },
      );
      expect(written).toBe(false);
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
      // Judged again on the stock as it is: on pace, the price stays.
      expect(await sweepAt('19:00')).toEqual({ judged: 1, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
    });

    it('purges the discovery lists only when a price moved', async () => {
      const id = await publishAt1830(await bag());
      await book(id, 2);
      invalidateNamespace.mockClear();
      await sweepAt('19:00');
      expect(invalidateNamespace).not.toHaveBeenCalled();
      await book(id, 0);
      await sweepAt('19:30');
      expect(invalidateNamespace).toHaveBeenCalled();
    });

    it('every level it sets is a whole 50 millimes, 40-90 % off and never past the deepest', async () => {
      // 13.700 from 7.900 (42 %) to 85 %: levels that need rounding up.
      const id = await publishAt1830(
        await bag(
          { enabled: true, deepestDiscount: 85 },
          { originalPrice: 13.7, discountedPrice: 7.9 },
        ),
      );
      const prices: number[] = [];
      for (const at of ['19:00', '19:30', '20:00', '20:30']) {
        await sweepAt(at);
        prices.push((await offerNow(id)).pricing.discountedPrice);
      }
      expect(prices).toEqual([6.45, 5, 3.55, 2.1]);
      for (const price of prices) {
        expect(Math.round(price * 1000) % 50).toBe(0);
        expect(isOfferDiscountAllowed(discountPercentOf(13.7, price))).toBe(true);
        expect(Math.round(price * 1000) * 100).toBeGreaterThanOrEqual(13700 * 15);
      }
    });

    it('reads and writes nothing while the feature is off', async () => {
      const id = await publishAt1830(await bag());
      flags = {};
      expect(await sweepAt('19:00')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(8);
    });
  });

  describe('what a drop leaves alone', () => {
    it('an order placed before a drop keeps the price it was placed at', async () => {
      const id = await publishAt1830(await bag());
      const dto = {
        items: [{ offerId: id.toHexString(), quantity: 1 }],
        pickupTimeSlot: { startTime: '19:00', endTime: '21:00' },
      } as unknown as CreateOrderDto;
      const built = async () => {
        const offer = await offerModel.findById(id).exec();
        type Builder = { validateAndBuildOrderItems: OrdersService['create'] };
        const result = (orders as unknown as Builder).validateAndBuildOrderItems(
          dto as never,
          [offer] as never,
        ) as unknown as { orderItems: Array<{ unitPrice: number }>; subtotal: number };
        return result;
      };
      clockAt('18:45');
      const before = await built();
      await connection.collection('orders').insertOne({
        _id: new Types.ObjectId(),
        items: before.orderItems,
        subtotal: before.subtotal,
      });

      await sweepAt('19:00');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7);
      const stored = await connection.collection('orders').findOne({});
      expect(stored?.['items'][0].unitPrice).toBe(8);
      expect(stored?.['subtotal']).toBe(8);
      // An order placed after the drop pays the new price.
      expect((await built()).orderItems[0]?.unitPrice).toBe(7);
    });

    it('bags added later take the current level, not the day start', async () => {
      const id = await publishAt1830(await bag());
      await sweepAt('19:00');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7);
      clockAt('19:10');
      await offersService.setListingOfferTotal(id.toHexString(), 12, OWNER);
      const offer = await offerNow(id);
      expect(offer.totalQuantity).toBe(12);
      expect(offer.pricing.discountedPrice).toBe(7);
      expect(offer.dynamicPricing).toMatchObject({ level: 1, checkpoint: 1 });
      // The next fifth judges pace on the new total: 4 of 12 at 2/5 (4.8) is behind.
      await book(id, 4);
      await sweepAt('19:30');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(6);
    });

    it('a price the shop sets by hand stops the sweep for the day', async () => {
      const id = await publishAt1830(await bag());
      await sweepAt('19:00');
      clockAt('19:10');
      await offersService.update(
        id.toHexString(),
        { pricing: { originalPrice: 20, discountedPrice: 7.5 } } as UpdateOfferDto,
        OWNER.userId,
        OWNER.role,
      );
      expect((await offerNow(id)).dynamicPricing?.stoppedAt).toBeInstanceOf(Date);
      expect(await sweepAt('19:30')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7.5);
    });

    it('an edit of the name, or one that sends the prices back unchanged, keeps the sweep going', async () => {
      const id = await publishAt1830(await bag());
      await sweepAt('19:00');
      clockAt('19:10');
      for (const body of [
        { title: 'Panier du soir, version longue' },
        // The web edit form sends the prices it was given when they are untouched.
        { pricing: { originalPrice: 20, discountedPrice: 7 } },
      ]) {
        await offersService.update(
          id.toHexString(),
          body as UpdateOfferDto,
          OWNER.userId,
          OWNER.role,
        );
      }
      expect((await offerNow(id)).dynamicPricing?.stoppedAt).toBeUndefined();
      await sweepAt('19:30');
      expect((await offerNow(id)).pricing.discountedPrice).toBe(6);
    });

    it('prices sent back unchanged never overwrite a step written while the edit was saving', async () => {
      const id = await publishAt1830(await bag());
      await sweepAt('19:00');
      clockAt('19:10');
      // The sweep's next step lands after the edit read the offer, before it wrote.
      const service = offersService as unknown as {
        writeOfferUpdate: (...args: unknown[]) => Promise<unknown>;
      };
      const write = service.writeOfferUpdate.bind(offersService);
      const spy = jest
        .spyOn(service, 'writeOfferUpdate')
        .mockImplementationOnce(async (...args) => {
          const stepped = await offersService.writeDynamicPricingStep(
            id,
            { level: 1, checkpoint: 1, price: 7, stock: await stockOf(id) },
            { level: 2, checkpoint: 2, price: 6, originalPrice: 20 },
          );
          expect(stepped).toBe(true);
          const written = await write(...args);
          return written;
        });
      await offersService.update(
        id.toHexString(),
        {
          title: 'Panier du soir',
          pricing: { originalPrice: 20, discountedPrice: 7 },
        } as UpdateOfferDto,
        OWNER.userId,
        OWNER.role,
      );
      spy.mockRestore();
      const offer = await offerNow(id);
      expect(offer.pricing.discountedPrice).toBe(6);
      expect(offer.dynamicPricing?.level).toBe(2);
      expect(offer.dynamicPricing?.stoppedAt).toBeUndefined();
    });

    it('moving the pickup window stops the sweep: its fifths belong to the old window', async () => {
      const id = await publishAt1830(await bag());
      await sweepAt('19:00');
      clockAt('19:10');
      await offersService.update(
        id.toHexString(),
        { availableUntil: tunis('21:30').toISOString() } as UpdateOfferDto,
        OWNER.userId,
        OWNER.role,
      );
      expect((await offerNow(id)).dynamicPricing?.stoppedAt).toBeInstanceOf(Date);
      expect(await sweepAt('19:30')).toEqual({ judged: 0, lowered: 0, noticed: 0 });
      expect((await offerNow(id)).pricing.discountedPrice).toBe(7);
    });

    it('a level held at the price before it is not a drop: no notice day is claimed', async () => {
      // 10.000 at 4.210, deepest 58 %: levels 1-3 would round up above 4.210, so they are held there.
      const id = await publishAt1830(
        await bag(
          { enabled: true, deepestDiscount: 58 },
          { originalPrice: 10, discountedPrice: 4.21 },
        ),
      );
      expect((await offerNow(id)).dynamicPricing?.levels).toEqual([4.21, 4.21, 4.21, 4.21, 4.2]);

      expect(await sweepAt('19:00')).toEqual({ judged: 1, lowered: 0, noticed: 0 });

      const offer = await offerModel.collection.findOne({ _id: id });
      expect(offer?.['dynamicPricing']).toMatchObject({ level: 1, checkpoint: 1 });
      expect(offer?.['dynamicPricing']?.noticeDate).toBeUndefined();
      expect((await offerNow(id)).pricing.discountedPrice).toBe(4.21);
    });
  });

  describe("the bag's setting", () => {
    const update = async (id: Types.ObjectId, body: Json) => {
      const written = await listings.update(id.toHexString(), body as never, OWNER);
      return written;
    };

    it('is off with the suggested 70 % until the shop sets it', async () => {
      const id = await bag(null);
      const view = await update(id, { autoPublish: false });
      expect(view.dynamicPricing).toEqual({ enabled: false, deepestDiscount: 70 });
    });

    it('is stored when the bag can honour it', async () => {
      const id = await bag(null);
      const view = await update(id, { dynamicPricing: { enabled: true, deepestDiscount: 90 } });
      expect(view.dynamicPricing).toEqual({ enabled: true, deepestDiscount: 90 });
    });

    it.each([
      [
        'a deepest discount past 90 %',
        { enabled: true, deepestDiscount: 95 },
        'DYNAMIC_PRICE_DEEPEST_RANGE',
      ],
      [
        'a deepest discount under 40 %',
        { enabled: false, deepestDiscount: 30 },
        'DYNAMIC_PRICE_DEEPEST_RANGE',
      ],
      // The bag is 60 % off: 60 is not deeper.
      [
        'a deepest discount no deeper than the bag',
        { enabled: true, deepestDiscount: 60 },
        'DYNAMIC_PRICE_NOT_DEEPER',
      ],
    ])('refuses %s, and writes nothing', async (_label, setting, code) => {
      const id = await bag(null);
      expect(await refusalOf(update(id, { dynamicPricing: setting }))).toBe(code);
      expect((await listingModel.findById(id).lean().exec())?.dynamicPricing).toBeUndefined();
    });

    it('refuses a new price the setting it runs with cannot honour', async () => {
      const id = await bag({ enabled: true, deepestDiscount: 70 });
      // 75 % off is already deeper than 70 %.
      const code = await refusalOf(
        update(id, {
          pricing: { originalPrice: 20, discountedPrice: 5 },
        }),
      );
      expect(code).toBe('DYNAMIC_PRICE_NOT_DEEPER');
      expect((await listingModel.findById(id).lean().exec())?.pricing?.discountedPrice).toBe(8);
    });

    it('keeps a deeper setting while it is off, whatever the price', async () => {
      const id = await bag(null);
      const view = await update(id, { dynamicPricing: { enabled: false, deepestDiscount: 50 } });
      expect(view.dynamicPricing).toEqual({ enabled: false, deepestDiscount: 50 });
    });
  });
});
