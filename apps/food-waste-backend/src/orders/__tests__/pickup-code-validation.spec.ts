import { ConfirmPickupSchema, PICKUP_CODE_PATTERN, UserRole } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';
import { Mongoose, Types } from 'mongoose';

import { createAppValidationPipe } from '../../common/errors';
import { ConfirmPickupDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';
import { OrderSchema, OrderStatus } from '../schemas/order.schema';

/**
 * An order code is four ASCII digits (six for an order placed before the
 * change), and it is a credential: whoever has it can collect the order. So
 * every validation path must enforce the format, and none may echo the code
 * back in an error message or a log line.
 */

const CODE = '482915';
const QR = 'f3a9c1d27b6e4f0a8c5d2e1b9a7f6c3d4e2b1a0f';

const VALID = ['0427', '0000', '9999', '4829', '482915', '100000', '999999', '000000'];
const INVALID: [string, unknown][] = [
  ['three digits', '482'],
  ['five digits', '48291'],
  ['seven digits', '4829150'],
  ['empty', ''],
  ['a letter', '48a915'],
  ['letters only', 'abcdef'],
  ['a decimal point', '4829.5'],
  ['a minus sign', '-48291'],
  ['inner space', '482 915'],
  ['leading space', ' 482915'],
  ['trailing newline', '482915\n'],
  ['Arabic-Indic digits', '٤٨٢٩١٥'],
  ['full-width digits', '４８２９１５'],
];

describe('pickup code validation', () => {
  describe('PICKUP_CODE_PATTERN', () => {
    it.each(VALID)('accepts %s', code => {
      expect(PICKUP_CODE_PATTERN.test(code)).toBe(true);
    });

    it.each(INVALID)('rejects %s', (_label, code) => {
      expect(PICKUP_CODE_PATTERN.test(code as string)).toBe(false);
    });

    const generator = () =>
      Object.create(OrdersService.prototype) as {
        generatePickupCode: () => string;
      };

    it('agrees with the generator: every generated code is four valid digits', () => {
      const service = generator();
      for (let i = 0; i < 10_000; i++) {
        const code = service.generatePickupCode();
        expect(code).toMatch(/^[0-9]{4}$/);
        expect(PICKUP_CODE_PATTERN.test(code)).toBe(true);
      }
    });

    it.each([
      [0, '0000'],
      [7, '0007'],
      [427, '0427'],
      [9999, '9999'],
    ])('the generator keeps leading zeros: %i -> %s', (drawn, code) => {
      // The node module itself: the service's namespace import reads through to it.
      const draw = jest
        .spyOn(jest.requireActual<typeof import('crypto')>('crypto'), 'randomInt')
        .mockImplementation((() => drawn) as never);
      try {
        expect(generator().generatePickupCode()).toBe(code);
        // The whole range, 0000 to 9999: randomInt's upper bound is exclusive.
        expect(draw).toHaveBeenCalledWith(0, 10000);
      } finally {
        draw.mockRestore();
      }
    });
  });

  describe('Order schema', () => {
    const OrderModel = new Mongoose().model('Order', OrderSchema);
    const errorFor = (pickupCode: unknown) =>
      new OrderModel({
        pickupDetails: {
          timeSlot: { startTime: '17:00', endTime: '18:00' },
          scheduledDate: new Date(),
          qrCode: QR,
          pickupCode,
        },
      }).validateSync(['pickupDetails.pickupCode'])?.errors['pickupDetails.pickupCode'];

    it.each(VALID)('stores %s', code => {
      expect(errorFor(code)).toBeUndefined();
    });

    it('casts a numeric code to its six-digit string', () => {
      expect(errorFor(482915)).toBeUndefined();
    });

    it.each(INVALID.filter(([label]) => label !== 'empty'))('refuses %s', (_label, code) => {
      expect(errorFor(code)?.message).toBe('Pickup code must be 4 or 6 digits.');
    });

    it('refuses a missing code', () => {
      expect(errorFor(undefined)?.kind).toBe('required');
    });

    it('never echoes the refused value in its message', () => {
      expect(errorFor('4829157')?.message).not.toContain('4829157');
    });
  });

  describe('POST /orders/:id/confirm-pickup body (the real validation pipe)', () => {
    const pipe = createAppValidationPipe();
    const parse = async (body: Record<string, unknown>): Promise<ConfirmPickupDto> => {
      const dto = (await pipe.transform(body, {
        type: 'body',
        metatype: ConfirmPickupDto,
      })) as ConfirmPickupDto;
      return dto;
    };
    const rejection = async (body: Record<string, unknown>): Promise<BadRequestException> => {
      const error: unknown = await parse(body).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BadRequestException);
      return error as BadRequestException;
    };

    it.each(VALID)('accepts %s', async code => {
      await expect(parse({ pickupCode: code })).resolves.toMatchObject({ pickupCode: code });
    });

    it.each([
      ['spaces typed between the digits', '482 915'],
      ['a dash', '482-915'],
    ])('strips %s and accepts the six digits', async (_label, input) => {
      await expect(parse({ pickupCode: input })).resolves.toMatchObject({ pickupCode: CODE });
    });

    it('strips a space inside a four-digit code and keeps its leading zero', async () => {
      await expect(parse({ pickupCode: '04 27' })).resolves.toMatchObject({ pickupCode: '0427' });
    });

    it('accepts a JSON number of six digits', async () => {
      await expect(parse({ pickupCode: 482915 })).resolves.toMatchObject({ pickupCode: CODE });
    });

    it.each<[string, unknown]>([
      ['three digits', '482'],
      ['five digits', '48291'],
      ['seven digits', '4829150'],
      ['a JSON number that drops a leading zero (427)', 427],
      ['letters only (stripped to empty)', 'abcdef'],
      ['Arabic-Indic digits (stripped to empty)', '٤٨٢٩١٥'],
      // Length(6, 6) alone accepted this: the sanitizer only strips strings.
      ['a JSON number with a decimal', 1234.5],
      ['a negative JSON number', -48291],
      ['an object', { $gt: '' }],
      ['missing', undefined],
    ])('rejects %s', async (_label, pickupCode) => {
      await rejection(pickupCode === undefined ? {} : { pickupCode });
    });

    it('reports a bad format by code, without the submitted value', async () => {
      const error = await rejection({ pickupCode: 1234.5 });
      const body = JSON.stringify(error.getResponse());

      expect(body).toContain('VALIDATION_FORMAT');
      expect(body).not.toContain('1234.5');
    });
  });

  describe('shared zod schema', () => {
    it.each(VALID)('accepts %s', code => {
      expect(ConfirmPickupSchema.safeParse({ pickupCode: code }).success).toBe(true);
    });

    it.each(INVALID)('rejects %s', (_label, code) => {
      expect(ConfirmPickupSchema.safeParse({ pickupCode: code }).success).toBe(false);
    });
  });

  describe('confirmPickup never logs the credentials', () => {
    const customerId = new Types.ObjectId();
    const logged: unknown[] = [];
    const capture = (...args: unknown[]): void => {
      logged.push(...args);
    };

    const service = (): OrdersService => {
      const s = Object.create(OrdersService.prototype) as OrdersService;
      Object.assign(s, {
        appLogger: { log: capture, warn: capture, error: capture, debug: capture },
        logger: { log: capture, warn: capture, error: capture, debug: capture },
        // confirmPickup reads the order without the generic access check:
        // its own role rules decide who may confirm.
        readOrderDetail: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          status: OrderStatus.RESERVED,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          customerId: { _id: customerId },
          merchantId: { _id: new Types.ObjectId() },
          pickupDetails: { pickupCode: CODE, qrCode: QR },
        }),
        trackFailedPickupAttempt: jest.fn().mockResolvedValue(undefined),
        // The first step after validation: stop there, the logs are what matter.
        orderModel: { db: { startSession: jest.fn().mockRejectedValue(new Error('stop')) } },
      });
      return s;
    };

    const confirm = async (pickupCode: string): Promise<unknown> => {
      const outcome: unknown = await service()
        .confirmPickup(
          new Types.ObjectId().toString(),
          { pickupCode } as ConfirmPickupDto,
          customerId.toString(),
          UserRole.CONSUMER,
        )
        .then(
          () => 'resolved',
          (e: unknown) => e,
        );
      return outcome;
    };

    beforeEach(() => {
      logged.length = 0;
    });

    it('a wrong code: rejected, and neither code appears in any log or the error', async () => {
      const outcome = await confirm('111111');

      expect(outcome).toBeInstanceOf(BadRequestException);
      const text = JSON.stringify([logged, (outcome as BadRequestException).getResponse()]);
      expect(text).toContain('rejected');
      expect(text).not.toContain(CODE);
      expect(text).not.toContain(QR);
    });

    it('the right code: accepted, and neither code appears in any log', async () => {
      const outcome = await confirm(CODE);

      expect((outcome as Error).message).toBe('stop');
      const text = JSON.stringify(logged);
      expect(text).toContain('accepted');
      expect(text).not.toContain(CODE);
      expect(text).not.toContain(QR);
    });
  });
});
