/**
 * SubscriptionService.handleWebhook — the amount actually captured
 *
 * The Konnect silentWebhook carries no signature, so both payment flows treat
 * its payload as untrusted and re-fetch authoritative state from Konnect's API
 * before crediting anything. The order flow then also checks that the amount
 * Konnect captured equals what the order was priced at
 * (konnect-order.service.ts). The subscription flow did not.
 *
 * That asymmetry was the gap: `status === 'completed'` says a payment
 * succeeded, not that it succeeded for the right price. The webhook reads
 * `pendingTier` / `pendingCycle` off the establishment to decide what to grant,
 * so a completed payment for one month of Standard would activate whatever
 * those fields said at the time — up to a yearly Pro subscription, a 24x
 * difference in value.
 *
 * These tests drive the grant decision against the amount the payment was
 * started for: `pendingAmountMillimes`, stored at initiate, or the shared price
 * table (`@foodwaste/shared`) for a payment started before that field existed.
 * The mismatch case must leave the establishment completely untouched — a
 * partially applied grant is worse than none, because the pending fields are
 * what a human would reconcile from.
 */

import {
  subscriptionPrice,
  type SubscriptionCycle,
  type SubscriptionTier,
} from '@foodwaste/shared';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { CacheService } from '../../common/services/cache.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { Establishment } from '../../establishments/schemas/establishment.schema';
import { User } from '../../users/schemas/user.schema';
import { KonnectService } from '../services/konnect.service';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { SubscriptionService } from '../services/subscription.service';

import type { TestingModule } from '@nestjs/testing';

const ESTABLISHMENT_ID = '507f1f77bcf86cd799439011';
const PAYMENT_REF = 'ref_abc123';

/** What each plan is charged, TTC: the shared table, pinned to the owner's grid in its own spec. */
const ttc = (tier: SubscriptionTier, cycle: SubscriptionCycle): number =>
  subscriptionPrice(tier, cycle).ttcMillimes;

const PRICE = {
  standardMonthly: ttc('standard', 'monthly'),
  standardYearly: ttc('standard', 'yearly'),
  proMonthly: ttc('pro', 'monthly'),
  proYearly: ttc('pro', 'yearly'),
} as const;

/** The monthly Standard price charged before 2026-11-17, TTC. */
const OLD_STANDARD_MONTHLY = 15_500;

/** The monthly Standard price before tax: what a charge that forgot the VAT would capture. */
const STANDARD_MONTHLY_HT = 19_900;

describe('SubscriptionService.handleWebhook — amount verification', () => {
  let service: SubscriptionService;
  let findByIdAndUpdate: jest.Mock;
  let getPaymentDetails: jest.Mock;
  let emit: jest.Mock;

  /**
   * Builds an establishment doc whose pending fields ask for `tier`/`cycle`,
   * started for `storedAmount` (absent: a payment started before the amount
   * was stored).
   */
  const establishmentAsking = (tier: string, cycle: string, storedAmount?: unknown) => {
    const pending: Record<string, unknown> = {
      pendingTier: tier,
      pendingCycle: cycle,
      pendingAmountMillimes: storedAmount,
    };
    return {
      _id: { toString: () => ESTABLISHMENT_ID },
      name: 'Test Bakery',
      ownerId: { toString: () => 'owner-1' },
      subscriptionStatus: 'unpaid',
      subscriptionExpiresAt: undefined,
      get: (field: string) => pending[field],
    };
  };

  const arrange = (opts: {
    tier: string;
    cycle: string;
    paidMillimes: number;
    storedAmount?: unknown;
  }) => {
    getPaymentDetails.mockResolvedValue({
      payment: { status: 'completed', amount: opts.paidMillimes, id: 'konnect-1' },
    });

    const establishmentModel = {
      findOne: jest.fn().mockReturnValue({
        exec: jest
          .fn()
          .mockResolvedValue(establishmentAsking(opts.tier, opts.cycle, opts.storedAmount)),
      }),
      findByIdAndUpdate,
    };
    return establishmentModel;
  };

  const build = async (establishmentModel: unknown) => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubscriptionService,
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: KonnectService, useValue: { getPaymentDetails } },
        { provide: EventBusService, useValue: { emit } },
        { provide: CacheService, useValue: { del: jest.fn().mockResolvedValue(undefined) } },
        { provide: StorePageRevalidationService, useValue: storePageRevalidationStub() },
      ],
    }).compile();

    return module.get<SubscriptionService>(SubscriptionService);
  };

  /** The update the grant wrote. */
  const grant = (): Record<string, Record<string, unknown>> =>
    findByIdAndUpdate.mock.calls[0]?.[1] as Record<string, Record<string, unknown>>;

  beforeEach(() => {
    findByIdAndUpdate = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({}) });
    getPaymentDetails = jest.fn();
    emit = jest.fn().mockResolvedValue(undefined);
  });

  describe('the captured amount matches the requested plan', () => {
    describe.each([
      ['started with its amount stored', (paid: number): number | undefined => paid],
      ['started before amounts were stored', (): number | undefined => undefined],
    ])('%s', (_how, stored) => {
      it.each([
        ['standard', 'monthly', PRICE.standardMonthly],
        ['standard', 'yearly', PRICE.standardYearly],
        ['pro', 'monthly', PRICE.proMonthly],
        ['pro', 'yearly', PRICE.proYearly],
      ])('activates %s/%s when %d millimes were captured', async (tier, cycle, paid) => {
        const model = arrange({ tier, cycle, paidMillimes: paid, storedAmount: stored(paid) });
        service = await build(model);

        await service.handleWebhook({ payment_ref: PAYMENT_REF });

        expect(findByIdAndUpdate).toHaveBeenCalledTimes(1);
        expect(grant()['$set']?.['subscriptionStatus']).toBe('paid');
        expect(grant()['$set']?.['subscriptionTier']).toBe(tier);
        expect(grant()['$set']?.['subscriptionCycle']).toBe(cycle);
        // The pending payment is consumed whole: its amount goes with its plan.
        expect(grant()['$unset']).toEqual({
          pendingTier: 1,
          pendingCycle: 1,
          pendingAmountMillimes: 1,
        });
        expect(emit).toHaveBeenCalledWith(
          'establishment.subscription.activated',
          expect.anything(),
        );
      });
    });
  });

  describe('a payment is checked against the amount it was started for', () => {
    it('honours a payment started at the old price that completes after the change', async () => {
      // Started at 15.500 before the grid moved: the merchant was asked for
      // 15.500 and paid it, so it grants, although the table now says 23.681.
      const model = arrange({
        tier: 'standard',
        cycle: 'monthly',
        paidMillimes: OLD_STANDARD_MONTHLY,
        storedAmount: OLD_STANDARD_MONTHLY,
      });
      service = await build(model);

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      expect(grant()['$set']?.['subscriptionStatus']).toBe('paid');
    });

    it.each([
      [
        'the table price, for a payment started at the old one',
        OLD_STANDARD_MONTHLY,
        PRICE.standardMonthly,
      ],
      [
        'the old price, for a payment started at the table one',
        PRICE.standardMonthly,
        OLD_STANDARD_MONTHLY,
      ],
    ])('does not activate on %s', async (_case, storedAmount, paid) => {
      const model = arrange({
        tier: 'standard',
        cycle: 'monthly',
        paidMillimes: paid,
        storedAmount,
      });
      service = await build(model);

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      expect(findByIdAndUpdate).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it.each([
      ['zero', 0],
      ['negative', -23_681],
      ['a fraction', 23_681.5],
      ['not a number', Number.NaN],
      ['a string', '23681'],
      ['null', null],
    ])('treats a stored amount that is %s as absent: the table price decides', async (_k, bad) => {
      // Only initiatePayment writes the field, always a positive whole number;
      // a value it could not have written must not move the price to match.
      const free = arrange({
        tier: 'standard',
        cycle: 'monthly',
        paidMillimes: 0,
        storedAmount: bad,
      });
      service = await build(free);
      await service.handleWebhook({ payment_ref: PAYMENT_REF });
      expect(findByIdAndUpdate).not.toHaveBeenCalled();

      const table = arrange({
        tier: 'standard',
        cycle: 'monthly',
        paidMillimes: PRICE.standardMonthly,
        storedAmount: bad,
      });
      service = await build(table);
      await service.handleWebhook({ payment_ref: PAYMENT_REF });
      expect(grant()['$set']?.['subscriptionStatus']).toBe('paid');
    });
  });

  describe('the captured amount does not match', () => {
    it.each([
      // The attack this guards: pay for the cheapest plan, claim the dearest.
      ['pro', 'yearly', PRICE.standardMonthly, 'a monthly Standard payment claiming yearly Pro'],
      ['pro', 'monthly', PRICE.standardMonthly, 'a Standard payment claiming Pro'],
      ['standard', 'yearly', PRICE.standardMonthly, 'a monthly payment claiming a year'],
      ['standard', 'monthly', STANDARD_MONTHLY_HT, 'the price before tax, VAT left out'],
      ['standard', 'monthly', OLD_STANDARD_MONTHLY, 'the old price, with no amount stored'],
      ['standard', 'monthly', 1, 'a one-millime payment'],
      ['standard', 'monthly', 0, 'a zero-amount payment'],
    ])('does not activate %s/%s from %d millimes — %s', async (tier, cycle, paid) => {
      const model = arrange({ tier, cycle, paidMillimes: paid });
      service = await build(model);

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      // Nothing written and nothing emitted: a failed check leaves state
      // exactly as it was, so the pending fields survive for reconciliation.
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('does not activate when Konnect reports no amount at all', async () => {
      getPaymentDetails.mockResolvedValue({ payment: { status: 'completed', id: 'konnect-1' } });
      const model = {
        findOne: jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue(establishmentAsking('standard', 'monthly', PRICE.standardMonthly)),
        }),
        findByIdAndUpdate,
      };
      service = await build(model);

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      // `undefined !== expected` must fail closed, not read as "no objection".
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('checks that must still run before the amount is considered', () => {
    it('ignores a payment Konnect has not completed', async () => {
      getPaymentDetails.mockResolvedValue({
        payment: { status: 'pending', amount: PRICE.standardMonthly },
      });
      service = await build({ findOne: jest.fn(), findByIdAndUpdate });

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('ignores a webhook with no payment_ref, without calling Konnect', async () => {
      service = await build({ findOne: jest.fn(), findByIdAndUpdate });

      await service.handleWebhook({});

      expect(getPaymentDetails).not.toHaveBeenCalled();
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('ignores a reference that matches no establishment', async () => {
      getPaymentDetails.mockResolvedValue({
        payment: { status: 'completed', amount: PRICE.standardMonthly },
      });
      const model = {
        findOne: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(null) }),
        findByIdAndUpdate,
      };
      service = await build(model);

      await service.handleWebhook({ payment_ref: PAYMENT_REF });

      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });
});
