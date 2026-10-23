import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { OrderStatus } from '@foodwaste/shared';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { MerchantGoal, MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import {
  BAG_IMPACT,
  SUSTAINABILITY_FACTORS,
} from '../../analytics/constants/sustainability.constants';
import type {
  EsgTierResponse,
  EsgTierInfo,
  MonthlyGoalResponse,
  CarbonMetricsResponse,
  SocialImpactResponse,
} from '../dto/sustainability.dto';

// ── ESG Tier definitions ──────────────────────────────────────────────────────

const ESG_TIERS: { name: string; label: string; badge: string | null; threshold: number }[] = [
  { name: 'Apprenti', label: 'Apprenti', badge: null, threshold: 0 },
  { name: 'EcoActeur', label: 'Éco-Acteur', badge: null, threshold: 50 },
  { name: 'Ambassadeur', label: 'Ambassadeur', badge: null, threshold: 150 },
  { name: 'AmbassadeurElite', label: 'Ambassadeur', badge: 'Élite', threshold: 300 },
  { name: 'Legende', label: 'Légende', badge: null, threshold: 500 },
];

// Impact coefficients are shared with admin platform analytics so the two
// surfaces can never diverge. See BAG_IMPACT for the ADEME methodology notes.
const AVG_KG_PER_BAG = BAG_IMPACT.avgKgPerBag;
const AVG_CARBON_PER_KG = BAG_IMPACT.carbonPerKg;
const AVG_WATER_PER_KG = BAG_IMPACT.waterPerKg;
const MEALS_PER_KG = BAG_IMPACT.mealsPerKg;
const TND_VALUE_PER_KG = BAG_IMPACT.tndValuePerKg;
const CO2_PER_TREE_YEAR = BAG_IMPACT.co2PerTreeYear;

/**
 * "Since <day>" for a period start, the day read in Tunis. A Tunis midnight is
 * 23:00 UTC the day before, so the UTC date named the previous day for every
 * period the dashboard resolves. An invalid date (unreachable: the controller
 * validates `since` and resolves `period` itself) reads as all time rather
 * than throwing.
 */
function sinceLabel(startDate?: Date): string {
  const day = startDate ? TimezoneUtil.getCalendarDay(startDate) : null;
  return day ? `Since ${day}` : 'All time';
}

@Injectable()
export class SustainabilityService {
  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(MerchantGoal.name) private readonly goalModel: Model<MerchantGoalDocument>,
  ) {}

  // ── All-time bags saved ───────────────────────────────────────────────────

  async getAllTimeBagsSaved(merchantId: string, establishmentId?: string): Promise<number> {
    const matchStage: Record<string, unknown> = {
      merchantId: new Types.ObjectId(merchantId),
      status: { $in: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED] },
      isDeleted: { $ne: true },
    };
    if (establishmentId) {
      matchStage['establishmentId'] = new Types.ObjectId(establishmentId);
    }

    const result = await this.orderModel
      .aggregate([
        { $match: matchStage },
        {
          $project: {
            bagCount: { $sum: '$items.quantity' },
          },
        },
        {
          $group: {
            _id: null,
            total: { $sum: '$bagCount' },
          },
        },
      ])
      .exec();

    return (result[0] as { total?: number } | undefined)?.total ?? 0;
  }

  // ── ESG Tier ─────────────────────────────────────────────────────────────

  async getEsgTier(merchantId: string, establishmentId?: string): Promise<EsgTierResponse> {
    const bagsSaved = await this.getAllTimeBagsSaved(merchantId, establishmentId);

    // Find current tier (highest threshold not exceeding bagsSaved)
    let currentIndex = 0;
    for (let i = ESG_TIERS.length - 1; i >= 0; i--) {
      if (bagsSaved >= (ESG_TIERS[i]?.threshold ?? 0)) {
        currentIndex = i;
        break;
      }
    }

    const current = ESG_TIERS[currentIndex]!;
    const next = ESG_TIERS[currentIndex + 1] ?? null;

    // Ring progress: within-tier progress toward next tier
    let ringProgress = 100;
    if (next) {
      const tierRange = next.threshold - current.threshold;
      const progressInTier = bagsSaved - current.threshold;
      ringProgress = Math.min(Math.round((progressInTier / tierRange) * 100), 100);
    }

    const allTiers: EsgTierInfo[] = ESG_TIERS.map(tier => ({
      name: tier.name,
      label: tier.badge ? `${tier.label} ${tier.badge}` : tier.label,
      badge: tier.badge,
      threshold: tier.threshold,
      reached: bagsSaved >= tier.threshold,
    }));

    return {
      currentTier: current.name,
      currentLabel: current.label,
      currentBadge: current.badge,
      bagsSaved,
      ringProgress,
      nextTier: next?.name ?? null,
      nextMilestoneAt: next?.threshold ?? null,
      remaining: next ? Math.max(0, next.threshold - bagsSaved) : null,
      allTiers,
    };
  }

  // ── Monthly goal ─────────────────────────────────────────────────────────

  private async getOrCreateGoal(merchantId: string): Promise<MerchantGoalDocument> {
    const existing = await this.goalModel
      .findOne({ merchantId: new Types.ObjectId(merchantId) })
      .exec();

    if (existing) {
      return existing;
    }

    return this.goalModel.create({
      merchantId: new Types.ObjectId(merchantId),
      targetBagsPerMonth: 300,
    });
  }

  async getMonthlyGoal(merchantId: string, establishmentId?: string): Promise<MonthlyGoalResponse> {
    const goal = await this.getOrCreateGoal(merchantId);

    // The Tunis month. The server's zone (UTC in production) started it an
    // hour late and labelled the first hour of the 1st with the month before.
    const now = new Date();
    const startOfMonth = TimezoneUtil.getStartOfMonth(now);
    // Never null: `now` is a valid date by construction.
    const monthLabel = TimezoneUtil.getCalendarMonth(now) ?? '';

    const matchStage: Record<string, unknown> = {
      merchantId: new Types.ObjectId(merchantId),
      status: { $in: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED] },
      isDeleted: { $ne: true },
      createdAt: { $gte: startOfMonth },
    };
    if (establishmentId) {
      matchStage['establishmentId'] = new Types.ObjectId(establishmentId);
    }

    const result = await this.orderModel
      .aggregate([
        { $match: matchStage },
        {
          $project: { bagCount: { $sum: '$items.quantity' } },
        },
        {
          $group: { _id: null, total: { $sum: '$bagCount' } },
        },
      ])
      .exec();

    const currentMonthBags = (result[0] as { total?: number } | undefined)?.total ?? 0;
    const targetBags = goal.targetBagsPerMonth;
    const progressPercentage = Math.min(Math.round((currentMonthBags / targetBags) * 100), 100);
    const carbonAvoided = currentMonthBags * AVG_KG_PER_BAG * AVG_CARBON_PER_KG;
    const treesEquivalent = Math.max(1, Math.round(carbonAvoided / CO2_PER_TREE_YEAR));

    return {
      targetBagsPerMonth: targetBags,
      currentMonthBags,
      progressPercentage,
      month: monthLabel,
      treesEquivalent,
    };
  }

  async updateMonthlyGoal(
    merchantId: string,
    targetBagsPerMonth: number,
    establishmentId?: string,
  ): Promise<MonthlyGoalResponse> {
    await this.goalModel
      .findOneAndUpdate(
        { merchantId: new Types.ObjectId(merchantId) },
        { targetBagsPerMonth },
        { upsert: true, new: true },
      )
      .exec();

    return this.getMonthlyGoal(merchantId, establishmentId);
  }

  // ── Carbon metrics ────────────────────────────────────────────────────────

  async getCarbonMetrics(
    merchantId: string,
    startDate?: Date,
    establishmentId?: string,
  ): Promise<CarbonMetricsResponse> {
    const matchStage: Record<string, unknown> = {
      merchantId: new Types.ObjectId(merchantId),
      status: { $in: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED] },
      isDeleted: { $ne: true },
    };
    if (startDate) {
      matchStage['createdAt'] = { $gte: startDate };
    }
    if (establishmentId) {
      matchStage['establishmentId'] = new Types.ObjectId(establishmentId);
    }

    const result = await this.orderModel
      .aggregate([
        { $match: matchStage },
        { $project: { bagCount: { $sum: '$items.quantity' } } },
        { $group: { _id: null, total: { $sum: '$bagCount' } } },
      ])
      .exec();

    const bagsSaved = (result[0] as { total?: number } | undefined)?.total ?? 0;
    const foodWeightKg = bagsSaved * AVG_KG_PER_BAG;
    const carbonKgAvoided = Math.round(foodWeightKg * AVG_CARBON_PER_KG * 10) / 10;
    const waterLitersAvoided = Math.round(foodWeightKg * AVG_WATER_PER_KG);
    const packagingKgSaved =
      Math.round(foodWeightKg * SUSTAINABILITY_FACTORS.packagingReduction * 10) / 10;
    const energyKwhSaved =
      Math.round(foodWeightKg * SUSTAINABILITY_FACTORS.energySavings * 10) / 10;
    const carKmEquivalent = Math.round(carbonKgAvoided * (1000 / 120)); // avg car: 120gCO2/km
    const treesEquivalent = Math.max(1, Math.round(carbonKgAvoided / CO2_PER_TREE_YEAR));

    const periodLabel = sinceLabel(startDate);

    return {
      bagsSaved,
      foodWeightKg: Math.round(foodWeightKg * 10) / 10,
      carbonKgAvoided,
      waterLitersAvoided,
      packagingKgSaved,
      energyKwhSaved,
      carKmEquivalent,
      treesEquivalent,
      periodLabel,
    };
  }

  // ── Social impact ─────────────────────────────────────────────────────────

  async getSocialImpact(
    merchantId: string,
    startDate?: Date,
    establishmentId?: string,
  ): Promise<SocialImpactResponse> {
    const matchStage: Record<string, unknown> = {
      merchantId: new Types.ObjectId(merchantId),
      status: { $in: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED] },
      isDeleted: { $ne: true },
    };
    if (startDate) {
      matchStage['createdAt'] = { $gte: startDate };
    }
    if (establishmentId) {
      matchStage['establishmentId'] = new Types.ObjectId(establishmentId);
    }

    const result = await this.orderModel
      .aggregate([
        { $match: matchStage },
        { $project: { bagCount: { $sum: '$items.quantity' } } },
        { $group: { _id: null, total: { $sum: '$bagCount' } } },
      ])
      .exec();

    const bagsSaved = (result[0] as { total?: number } | undefined)?.total ?? 0;
    const foodWeightKg = Math.round(bagsSaved * AVG_KG_PER_BAG * 10) / 10;
    const mealsDistributed = Math.round(foodWeightKg * MEALS_PER_KG);
    const peopleServedEstimate = Math.round(mealsDistributed / 3); // 3 meals/day
    const estimatedValueTnd = Math.round(foodWeightKg * TND_VALUE_PER_KG * 10) / 10;
    const periodLabel = sinceLabel(startDate);

    return {
      bagsSaved,
      mealsDistributed,
      peopleServedEstimate,
      foodWeightKg,
      estimatedValueTnd,
      periodLabel,
    };
  }
}
