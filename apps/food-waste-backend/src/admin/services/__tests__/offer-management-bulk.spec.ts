import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';

import { appError, type ErrorCode } from '../../../common/errors';
import type { BulkOfferActionDto } from '../../dto/admin-offer-query.dto';
import { OfferManagementService } from '../offer-management.service';

/**
 * How the admin bulk offer action counts what the single-offer rule did to
 * each offer (`OffersService.applyAdminOfferAction`): written, already as
 * asked, refused with a code, or failed outright. The rule itself, and that
 * the bulk action stores what the single routes store, are proven against
 * real MongoDB in `test/flows/offer-counts-integrity.integration.spec.ts`
 * (section 6b); this pins the counting, the order and the one cache purge.
 */

const A = '66a1b2c3d4e5f6789012ab01';
const B = '66a1b2c3d4e5f6789012ab02';
const C = '66a1b2c3d4e5f6789012ab03';

const AUDIT = {
  adminId: '66a1b2c3d4e5f6789012ad01',
  adminEmail: 'admin@test.tn',
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
};

const refused = (code: ErrorCode, status = HttpStatus.BAD_REQUEST) =>
  new HttpException(appError(code), status);

/** Per offer id, what the single-offer rule does: nothing thrown means written. */
type Outcomes = Record<string, Error | undefined>;

function build(outcomes: Outcomes) {
  const applied: Array<[string, string, string, string | undefined]> = [];
  const applyAdminOfferAction = jest.fn(
    async (offerId: string, action: string, adminId: string, reason?: string): Promise<void> => {
      applied.push([offerId, action, adminId, reason]);
      const outcome = outcomes[offerId];
      if (outcome) {
        await Promise.reject(outcome);
      }
    },
  );
  const purgeDiscoveryListsAfter = jest.fn();
  const createAuditLog = jest.fn().mockResolvedValue(undefined);
  const service = new OfferManagementService(
    {} as never,
    { createAuditLog } as never,
    { applyAdminOfferAction, purgeDiscoveryListsAfter } as never,
  );
  return { service, applied, purgeDiscoveryListsAfter, createAuditLog };
}

const dto = (
  action: BulkOfferActionDto['action'],
  offerIds: string[],
  reason?: string,
): BulkOfferActionDto => ({ action, offerIds, ...(reason ? { reason } : {}) });

describe('OfferManagementService.bulkAction', () => {
  it('runs the rule once per offer, in request order, an id sent twice once', async () => {
    const { service, applied } = build({});

    await service.bulkAction(dto('delete', [B, A, B, C, A], 'Doublon'), AUDIT);

    expect(applied).toEqual([
      [B, 'delete', AUDIT.adminId, 'Doublon'],
      [A, 'delete', AUDIT.adminId, 'Doublon'],
      [C, 'delete', AUDIT.adminId, 'Doublon'],
    ]);
  });

  it('counts written and already-as-asked offers processed, and lists each refusal with its code', async () => {
    const { service } = build({
      [A]: refused('OFFER_HAS_RESERVATIONS'),
      [B]: refused('OFFER_STATE_UNCHANGED'),
      [C]: new NotFoundException(appError('OFFER_NOT_FOUND')),
    });
    const D = '66a1b2c3d4e5f6789012ab04';

    const result = await service.bulkAction(dto('disable', [C, A, B, D]), AUDIT);

    expect(result).toEqual({
      processed: 2,
      failed: [C, A],
      failedReasons: { [C]: 'OFFER_NOT_FOUND', [A]: 'OFFER_HAS_RESERVATIONS' },
      action: 'disable',
    });
  });

  it('purges the cached lists once for the whole call when an offer was written', async () => {
    const { service, purgeDiscoveryListsAfter } = build({
      [B]: new ConflictException(appError('OFFER_CHANGED')),
    });

    await service.bulkAction(dto('feature', [A, B, C]), AUDIT);

    expect(purgeDiscoveryListsAfter.mock.calls).toEqual([['feature']]);
  });

  it.each([
    ['every offer refused', { [A]: refused('OFFER_CANNOT_TOGGLE') }],
    ['every offer already as asked', { [A]: refused('OFFER_STATE_UNCHANGED') }],
  ])('purges nothing when nothing was written: %s', async (_case, outcomes: Outcomes) => {
    const { service, purgeDiscoveryListsAfter } = build(outcomes);

    await service.bulkAction(dto('enable', [A]), AUDIT);

    expect(purgeDiscoveryListsAfter).not.toHaveBeenCalled();
  });

  it.each([
    ['a database failure', new Error('connection lost')],
    ['a server error', refused('OFFER_CHANGED', HttpStatus.INTERNAL_SERVER_ERROR)],
    ['a refusal with no code', new BadRequestException('plain text')],
    ['a refusal answered as plain text', new HttpException('plain text', HttpStatus.BAD_REQUEST)],
    ['a refusal whose code is not text', new HttpException({ code: 42 }, HttpStatus.CONFLICT)],
  ])(
    '%s stops the action there: that offer and the rest are not done, the ones before are purged and audited',
    async (_c, error) => {
      const { service, applied, purgeDiscoveryListsAfter, createAuditLog } = build({ [B]: error });

      const result = await service.bulkAction(dto('unfeature', [A, B, C, B]), AUDIT);

      expect(result).toEqual({
        processed: 1,
        failed: [B, C],
        failedReasons: { [B]: 'BULK_ACTION_INTERRUPTED', [C]: 'BULK_ACTION_INTERRUPTED' },
        action: 'unfeature',
      });
      // C is not tried.
      expect(applied.map(([id]) => id)).toEqual([A, B]);
      expect(purgeDiscoveryListsAfter.mock.calls).toEqual([['unfeature']]);
      expect(createAuditLog.mock.calls).toEqual([
        [
          expect.objectContaining({
            newValue: {
              action: 'unfeature',
              offerCount: '1',
              offerIds: [A, B, C, B].join(','),
              interruptedAt: B,
            },
          }),
        ],
      ]);
    },
  );

  it('a failure before any write purges nothing, and still audits the attempt', async () => {
    const { service, purgeDiscoveryListsAfter, createAuditLog } = build({
      [A]: new Error('connection lost'),
    });

    const result = await service.bulkAction(dto('feature', [A]), AUDIT);

    expect(result.failedReasons).toEqual({ [A]: 'BULK_ACTION_INTERRUPTED' });
    expect(purgeDiscoveryListsAfter).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledTimes(1);
  });

  it('a delete with no reason is refused before any offer is touched', async () => {
    const { service, applied, createAuditLog } = build({});

    await expect(service.bulkAction(dto('delete', [A]), AUDIT)).rejects.toMatchObject({
      response: { code: 'REASON_REQUIRED' },
    });

    expect(applied).toEqual([]);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it('audits the action with the count of processed offers and the ids sent', async () => {
    const { service, createAuditLog } = build({ [B]: refused('OFFER_HAS_RESERVATIONS') });

    await service.bulkAction(dto('delete', [A, B], 'Doublon'), AUDIT);

    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: AUDIT.adminId,
        reason: 'Doublon',
        newValue: { action: 'delete', offerCount: '1', offerIds: `${A},${B}` },
      }),
    );
  });
});
