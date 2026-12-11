import { DonationGoalCategory } from '@foodwaste/shared';
import { Test } from '@nestjs/testing';

import { DonationsAdminController } from '../donations-admin.controller';
import { DonationsService } from '../donations.service';

import type { TestingModule } from '@nestjs/testing';

const VALID_ADMIN_ID = '507f1f77bcf86cd799439099';

const mockOverview = {
  goals: [],
  pendingAmount: 0.4,
  autoGoalCategory: DonationGoalCategory.TSHIRTS,
  totalGivenToGoals: 12,
  totalContributors: 3,
  currency: 'TND',
};

describe('DonationsAdminController', () => {
  let controller: DonationsAdminController;
  let donationsService: {
    getGoalsOverview: jest.Mock;
    updateGoalSettings: jest.Mock;
    getDonationHistory: jest.Mock;
  };

  beforeEach(async () => {
    donationsService = {
      getGoalsOverview: jest.fn().mockResolvedValue(mockOverview),
      updateGoalSettings: jest.fn().mockResolvedValue(mockOverview),
      getDonationHistory: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DonationsAdminController],
      providers: [{ provide: DonationsService, useValue: donationsService }],
    }).compile();

    controller = module.get<DonationsAdminController>(DonationsAdminController);
  });

  it('answers the five goals', async () => {
    const result = await controller.getActivePool();
    expect(result).toEqual({ message: 'Donation goals retrieved', data: mockOverview });
  });

  it('answers the past rounds by goal', async () => {
    const history = [{ category: DonationGoalCategory.PANTS, rounds: [] }];
    donationsService.getDonationHistory.mockResolvedValue(history);
    const result = await controller.getDonationHistory();
    expect(result).toEqual({ message: 'Donation history retrieved successfully', data: history });
  });

  describe('updatePool', () => {
    const dto = {
      categoryPricing: [{ category: DonationGoalCategory.PANTS, itemPrice: 2, targetCount: 10 }],
    };

    it('passes the goal settings to the service and answers the goals after the write', async () => {
      const result = await controller.updatePool(dto, VALID_ADMIN_ID);
      expect(donationsService.updateGoalSettings).toHaveBeenCalledWith(dto.categoryPricing);
      expect(result).toEqual({ message: 'Donation goals updated', data: mockOverview });
    });

    it('logs the admin userId (not undefined)', async () => {
      const logSpy = jest.spyOn(controller['logger'], 'log');
      await controller.updatePool(dto, VALID_ADMIN_ID);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(VALID_ADMIN_ID));
      expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('undefined'));
    });
  });

  it('the restart is gone: the controller has no reset', () => {
    expect((controller as unknown as Record<string, unknown>)['resetPool']).toBeUndefined();
  });
});
