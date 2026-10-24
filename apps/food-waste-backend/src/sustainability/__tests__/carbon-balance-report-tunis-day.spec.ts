import { UserRole } from '@foodwaste/shared';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { PDFPage } from 'pdf-lib';

import { Establishment } from '../../establishments/schemas/establishment.schema';
import { SustainabilityController } from '../controllers/sustainability.controller';
import { FundLedgerService } from '../services/fund-ledger.service';
import { PdfReportService } from '../services/pdf-report.service';
import { StreakService } from '../services/streak.service';
import { SustainabilityService } from '../services/sustainability.service';

import type { AuthenticatedRequest } from '../../common/decorators/get-user.decorator';
import type { Response } from 'express';

/**
 * The ESG carbon balance report names the Tunis day it was generated on, in
 * its file name and on its first page.
 *
 * Both read the server's zone (UTC in production): `toISOString()` for the
 * file name and `toLocaleDateString('fr-FR')` for "Genere le", so a report
 * downloaded at 00:30 in Tunis carried yesterday's date. No database is
 * involved: the date is a label, computed from the clock alone.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs in.
 */

/** 2 March 2026, 00:30 in Tunis; still 1 March in UTC. */
const AFTER_TUNIS_MIDNIGHT = new Date('2026-03-01T23:30:00.000Z');

const carbon = {
  bagsSaved: 3,
  carbonKgAvoided: 7.5,
  carKmEquivalent: 40,
  energyKwhSaved: 2,
  foodWeightKg: 3,
  packagingKgSaved: 0.3,
  treesEquivalent: 0.4,
  waterLitersAvoided: 3000,
};
const social = { estimatedValueTnd: 12, mealsDistributed: 6, peopleServedEstimate: 6 };
const tier = { allTiers: [], currentBadge: 'seed', currentLabel: 'Graine' };

describe('Carbon balance report - the Tunis day it was generated on', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('prints "Genere le" with the Tunis date', async () => {
    const drawn: string[] = [];
    jest.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (text: string) {
      drawn.push(text);
    });

    await new PdfReportService().generateCarbonBalanceReport({
      merchantName: 'merchant@example.com',
      tier,
      goal: {},
      carbon,
      social,
      generatedAt: AFTER_TUNIS_MIDNIGHT,
    } as never);

    expect(drawn).toContain('Généré le 02/03/2026');
  });

  it('names the downloaded file after the Tunis day', async () => {
    jest.useFakeTimers({ now: AFTER_TUNIS_MIDNIGHT });
    const pdfReportService = {
      generateCarbonBalanceReport: jest.fn().mockResolvedValue(Buffer.from('%PDF')),
    };
    const sustainabilityService = {
      getEsgTier: jest.fn().mockResolvedValue(tier),
      getMonthlyGoal: jest.fn().mockResolvedValue({}),
      getCarbonMetrics: jest.fn().mockResolvedValue(carbon),
      getSocialImpact: jest.fn().mockResolvedValue(social),
    };
    const module = await Test.createTestingModule({
      controllers: [SustainabilityController],
      providers: [
        { provide: SustainabilityService, useValue: sustainabilityService },
        { provide: FundLedgerService, useValue: {} },
        { provide: PdfReportService, useValue: pdfReportService },
        { provide: StreakService, useValue: {} },
        { provide: getModelToken(Establishment.name), useValue: {} },
      ],
    }).compile();
    const controller = module.get(SustainabilityController);
    const headers: Record<string, unknown> = {};
    const res = {
      set: (h: Record<string, unknown>) => Object.assign(headers, h),
      end: jest.fn(),
    } as unknown as Response;

    await controller.downloadCarbonBalanceReport(
      {
        user: { userId: '507f1f77bcf86cd799439011', email: 'm@test.tn', role: UserRole.MERCHANT },
      } as AuthenticatedRequest,
      undefined,
      res,
    );

    expect(headers['Content-Disposition']).toBe(
      'attachment; filename="bilan-carbone-2026-03-02.pdf"',
    );
  });
});
