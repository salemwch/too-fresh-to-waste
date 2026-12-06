/**
 * "Orderable now" (offers/utils/orderable.util.ts) claims to be order
 * creation's own rule. This drives both from one table on a real
 * replica set: the pickupDate rules of CreateOrderDto (class-validator, the
 * real decorators), the offer query and the item validation OrdersService.create
 * runs, with the pickupDate the app sends (max(now + 2 min, availableFrom),
 * CheckoutScreen.tsx:451). A change to either side that the other does not
 * make fails here, the DTO's booking horizon included.
 *
 * Order creation accepts a row when the DTO takes its pickupDate and the
 * service takes the bag in at least one of the offer's slots (a customer picks
 * one slot).
 *
 * They agree exactly, hidden offers included: order creation refuses an
 * offer an administrator hid (`isActive: false`), as isOrderableNow always
 * did (until 2026-12-01 it accepted one). Windows sit hours from now (a day, for the opening-tomorrow row) except the two rows at
 * the 30-day booking horizon, which sit `HORIZON_MARGIN` either side of that
 * line. The 2-minute pickupDate lead is far inside the send
 * cutoff (minMinutesBeforePickupEnds >= 15), so it never decides a push.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/orderable-order-parity
 */
import { OfferStatus } from '@foodwaste/shared';
import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import mongoose, { type ClientSession, type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { isOrderableNow } from '../../offers/utils/orderable.util';
import { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';

const MONGO_URI = requireMongoTestUri();
const MIN = 60_000;
const DAY = 86_400_000;
/**
 * How far either side of the 30-day line the boundary rows sit. The DTO adds
 * 30 calendar days (`setDate`), isOrderableNow adds 30 x 24 h; on a host whose
 * zone changes its clock inside that span the two differ by an hour, so a
 * margin of one hour would sit on the line. Two hours cannot flip.
 */
const HORIZON_MARGIN = 120 * MIN;

interface SlotSeed {
  startTime?: string;
  endTime?: string;
  maxOrders?: number | null;
  currentOrders?: number;
}

interface Row {
  status: OfferStatus;
  isActive: boolean;
  reservedQuantity: number;
  soldQuantity: number;
  fromMs: number;
  untilMs: number;
  pickupTimeSlots: SlotSeed[];
}

/** The slot a customer asks for when the offer lists none, and the seed default. */
const DEFAULT_SLOT = { startTime: '10:00', endTime: '12:00' };

const MORNING_FULL: SlotSeed = { ...DEFAULT_SLOT, maxOrders: 2, currentOrders: 2 };
const AFTERNOON_FULL: SlotSeed = {
  startTime: '14:00',
  endTime: '16:00',
  maxOrders: 2,
  currentOrders: 2,
};
const AFTERNOON_OPEN: SlotSeed = {
  startTime: '14:00',
  endTime: '16:00',
  maxOrders: 2,
  currentOrders: 0,
};

const BASE: Row = {
  status: OfferStatus.ACTIVE,
  isActive: true,
  reservedQuantity: 0,
  soldQuantity: 0,
  fromMs: -60 * MIN,
  untilMs: 240 * MIN,
  pickupTimeSlots: [{ maxOrders: 5, currentOrders: 0 }],
};

const ROWS: [string, Partial<Row>][] = [
  ['open', {}],
  ['sold out by count', { reservedQuantity: 3, soldQuantity: 2 }],
  ['SOLD_OUT', { status: OfferStatus.SOLD_OUT }],
  ['EXPIRED', { status: OfferStatus.EXPIRED }],
  ['DRAFT', { status: OfferStatus.DRAFT }],
  ['PAUSED', { status: OfferStatus.PAUSED }],
  ['ended an hour ago', { fromMs: -300 * MIN, untilMs: -60 * MIN }],
  ['opening tomorrow', { fromMs: DAY, untilMs: DAY + 240 * MIN }],
  [
    'opening just inside the 30-day horizon',
    { fromMs: 30 * DAY - HORIZON_MARGIN, untilMs: 30 * DAY - HORIZON_MARGIN + 240 * MIN },
  ],
  [
    'opening just past the 30-day horizon',
    { fromMs: 30 * DAY + HORIZON_MARGIN, untilMs: 30 * DAY + HORIZON_MARGIN + 240 * MIN },
  ],
  ['full in every slot', { pickupTimeSlots: [{ maxOrders: 2, currentOrders: 2 }] }],
  ['full in every one of two slots', { pickupTimeSlots: [MORNING_FULL, AFTERNOON_FULL] }],
  [
    'full in the first slot, open in the second',
    { pickupTimeSlots: [MORNING_FULL, AFTERNOON_OPEN] },
  ],
  [
    'open in the first slot, full in the second',
    { pickupTimeSlots: [AFTERNOON_OPEN, MORNING_FULL] },
  ],
  ['in a slot with no limit', { pickupTimeSlots: [{ maxOrders: null, currentOrders: 9 }] }],
  ['without a slot', { pickupTimeSlots: [] }],
  ['hidden', { isActive: false }],
];

describe('isOrderableNow agrees with order creation', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let orders: {
    findActiveOffersForOrder(dto: CreateOrderDto, session: ClientSession): Promise<OfferDocument[]>;
    validateAndBuildOrderItems(dto: CreateOrderDto, offers: OfferDocument[]): unknown;
  };
  const establishmentId = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `orderable_parity_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    // Safe: OfferSchema is built from the Offer class, so its documents are OfferDocuments.
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const service = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(service, {
      offerModel,
      appLogger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    // Safe: the two methods are private, so only the cast reaches them; they read
    // just this.offerModel (the query) and this.appLogger (the refusal log),
    // both set above, and their real signatures are the ones declared on `orders`.
    orders = service as unknown as typeof orders;
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  async function seed(row: Row, now: number): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      establishmentId,
      merchantId: new Types.ObjectId(),
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      type: 'surprise_bag',
      status: row.status,
      isActive: row.isActive,
      isDeleted: false,
      totalQuantity: 5,
      reservedQuantity: row.reservedQuantity,
      soldQuantity: row.soldQuantity,
      availableFrom: new Date(now + row.fromMs),
      availableUntil: new Date(now + row.untilMs),
      pickupTimeSlots: row.pickupTimeSlots.map(slot => ({ ...DEFAULT_SLOT, ...slot })),
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    } as never);
    return _id;
  }

  /**
   * What order creation decides for one bag, before it reserves: the DTO's
   * pickupDate rules first (only that field is read, so a field this test does
   * not send cannot decide the row), then the service's offer query and item
   * validation for each slot the offer lists (the one default slot when it
   * lists none, so a slot the offer does not have is refused by the service).
   * Accepted when one slot is.
   */
  async function orderCreationAccepts(offerId: Types.ObjectId, row: Row, now: number) {
    const pickupDate = new Date(Math.max(now + 2 * MIN, now + row.fromMs));
    const request = (pickupTimeSlot: { startTime: string; endTime: string }) =>
      plainToInstance(CreateOrderDto, {
        items: [{ offerId: offerId.toHexString(), quantity: 1 }],
        establishmentId: establishmentId.toHexString(),
        pickupTimeSlot,
        pickupDate: pickupDate.toISOString(),
      });

    const dtoErrors = await validate(request(DEFAULT_SLOT));
    if (dtoErrors.some(error => error.property === 'pickupDate')) {
      return false;
    }

    const slots =
      row.pickupTimeSlots.length > 0
        ? row.pickupTimeSlots.map(slot => ({ ...DEFAULT_SLOT, ...slot }))
        : [DEFAULT_SLOT];
    const session = await connection.startSession();
    try {
      for (const slot of slots) {
        const dto = request({ startTime: slot.startTime, endTime: slot.endTime });
        try {
          const found = await orders.findActiveOffersForOrder(dto, session);
          orders.validateAndBuildOrderItems(dto, found);
          return true;
        } catch (error) {
          // Order creation refuses with a BadRequestException; anything else
          // (a renamed method, a new this.x, a driver error) is a broken test.
          if (!(error instanceof HttpException)) {
            throw error;
          }
        }
      }
      return false;
    } finally {
      await session.endSession();
    }
  }

  it('really runs order creation: the open offer is accepted, a full slot refused', async () => {
    const now = Date.now();
    const full = { ...BASE, pickupTimeSlots: [{ maxOrders: 1, currentOrders: 1 }] };
    await expect(orderCreationAccepts(await seed(BASE, now), BASE, now)).resolves.toBe(true);
    await expect(orderCreationAccepts(await seed(full, now), full, now)).resolves.toBe(false);
  });

  it.each(ROWS)('they agree on an offer %s', async (_case, over) => {
    const row: Row = { ...BASE, ...over };
    const now = Date.now();
    const id = await seed(row, now);

    const accepts = await orderCreationAccepts(id, row, now);
    const orderable = isOrderableNow(
      {
        ...row,
        totalQuantity: 5,
        availableFrom: new Date(now + row.fromMs),
        availableUntil: new Date(now + row.untilMs),
      },
      new Date(now),
    );

    expect(orderable).toBe(accepts);
  });
});
