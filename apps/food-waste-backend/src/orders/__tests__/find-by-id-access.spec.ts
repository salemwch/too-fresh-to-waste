/**
 * Who may read an order's or a payment's detail: its customer, its merchant,
 * or an admin. Until 2026-11-03 both `findById`s took the requester as
 * optional and skipped the check whenever it was left out (Semgrep
 * wfa-authz-guard-skipped-when-identity-absent); the requester is now a
 * required argument, which the compiler holds. This holds the check itself,
 * driving the real methods with only `aggregate` mocked, from one table so the
 * two cannot drift.
 */
import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@foodwaste/shared';

import { PaymentService } from '../../payments/payments.service';
import { OrdersService } from '../order.service';

const RECORD_ID = '507f1f77bcf86cd799439011';
const CUSTOMER_ID = '507f1f77bcf86cd799439012';
const MERCHANT_ID = '507f1f77bcf86cd799439013';
const STRANGER_ID = '507f1f77bcf86cd799439014';

const record = {
  _id: RECORD_ID,
  customerId: { _id: CUSTOMER_ID },
  merchantId: { _id: MERCHANT_ID },
};

function aggregateReturning(result: unknown[]): { aggregate: jest.Mock } {
  return { aggregate: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(result) }) };
}

type Read = (id: string, userId: string, role: UserRole) => Promise<unknown>;

const SERVICES: [string, () => Read][] = [
  [
    'OrdersService',
    () => {
      const service = Object.create(OrdersService.prototype) as OrdersService;
      Object.assign(service, { orderModel: aggregateReturning([record]) });
      return async (id, userId, role) => {
        const found = await service.findById(id, userId, role);
        return found;
      };
    },
  ],
  [
    'PaymentService',
    () => {
      const service = Object.create(PaymentService.prototype) as PaymentService;
      Object.assign(service, { paymentModel: aggregateReturning([record]) });
      return async (id, userId, role) => {
        const found = await service.findById(id, userId, role);
        return found;
      };
    },
  ],
];

describe.each(SERVICES)('%s.findById access', (_, build) => {
  it.each([
    ['its customer', CUSTOMER_ID, UserRole.CONSUMER],
    ['its merchant', MERCHANT_ID, UserRole.MERCHANT],
    ['an admin who is neither', STRANGER_ID, UserRole.ADMIN],
  ])('answers %s', async (__, userId, role) => {
    await expect(build()(RECORD_ID, userId, role)).resolves.toBe(record);
  });

  // Every role but admin, as someone who is neither the customer nor the merchant.
  it.each(Object.values(UserRole).filter(role => role !== UserRole.ADMIN))(
    'refuses a %s who is neither its customer nor its merchant',
    async role => {
      const error = await build()(RECORD_ID, STRANGER_ID, role).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'ACCESS_DENIED' });
    },
  );
});
