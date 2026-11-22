/**
 * `cancellationCode` (why the platform cancelled an order, e.g. a store stop)
 * must survive the controller's transform: `excludeExtraneousValues: true`
 * drops every field without `@Expose()`, so the apps would never see it.
 * Run as OrdersController runs it: JSON round trip, then plainToInstance.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';

import { ConsumerOrderResponseDto, MerchantOrderResponseDto } from '../order-response.dto';

const plain = (extra: Record<string, unknown>) =>
  JSON.parse(
    JSON.stringify({ _id: 'order-1', orderNumber: 'ORD-1', status: 'cancelled', ...extra }),
  ) as Record<string, unknown>;

const DTOS: [string, new () => { cancellationCode?: string }][] = [
  ['consumer', ConsumerOrderResponseDto],
  ['merchant', MerchantOrderResponseDto],
];

describe.each(DTOS)('%s order response', (_name, Dto) => {
  it('keeps cancellationCode through the transform', () => {
    const out = plainToInstance(Dto, plain({ cancellationCode: 'TRIAL_EXPIRED' }), {
      excludeExtraneousValues: true,
    });

    expect(out.cancellationCode).toBe('TRIAL_EXPIRED');
  });

  it('leaves it absent for an order nobody cancelled', () => {
    const out = plainToInstance(Dto, plain({}), { excludeExtraneousValues: true });

    expect(out.cancellationCode).toBeUndefined();
  });
});
