import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { MerchantGoal, MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import {
  BAG_IMPACT,
  SUSTAINABILITY_FACTORS,
} from '../../analytics/constants/sustainability.constants';
import { bagImpact } from '../../analytics/utils/bag-impact.util';
import { scopeMatch, type SalesScope } from '../../merchant-sales/merchant-sales.scope';
import type {
  EsgTierResponse,
  EsgTierInfo,
  MonthlyGoalResponse,
  CarbonMetricsResponse,
  SocialImpactResponse,
} from '../dto/sustainability.dto';

// ── ESG Tier definitions ──────────────────────────────────────────────────────

/** The merchant tiers, by all-time bags. Web labels: `dashboard.merchantWins.tiers` (esg-tier-labels.spec.ts). */
export const ESG_TIERS: { name: string; label: string; badge: string | null; threshold: number }[] =
  [
    { name: 'Apprenti', label: 'Apprenti', badge: null, threshold: 0 },
    { name: 'EcoActeur', label: 'Éco-Acteur', badge: null, threshold: 50 },
    { name: 'Ambassadeur', label: 'Ambassadeur', badge: null, threshold: 150 },
    { name: 'AmbassadeurElite', label: 'Ambassadeur', badge: 'Élite', threshold: 300 },
    { name: 'Legende', label: 'Légende', badge: null, threshold: 500 },
  ];

// Impact figures come from `bagImpact`, shared with admin platform analytics so
// the two surfaces can never diverge. See BAG_IMPACT for the ADEME methodology.
const AVG_KG_PER_BAG = BAG_IMPACT.avgKgPerBag;
const TND_VALUE_PER_KG = BAG_IMPACT.tndValuePerKg;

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

  // ── Bags saved ────────────────────────────────────────────────────────────

  /**
   * Bags in the scope's fulfilled orders, from `since` when given: the one
   * count every figure on the page is built from, so they cannot disagree.
   * The scope is `salesScopeForRequest`'s, the one the earnings summary, chart
   * and payments read, so a location manager counts their assigned shop's
   * orders (whose `merchantId` is the owner, never the manager). A scope that
   * names no one counts nothing, never every order.
   */
  private async countBagsSaved(scope: SalesScope, since?: Date): Promise<number> {
    const scoped = scopeMatch(scope);
    if (!scoped) {
      return 0;
    }

    const result = await this.orderModel
      .aggregate([
        {
          $match: {
            ...scoped,
            status: { $in: FULFILLED_STATUSES },
            isDeleted: { $ne: true },
            ...(since ? { createdAt: { $gte: since } } : {}),
          },
        },
        { $project: { bagCount: { $sum: '$items.quantity' } } },
        { $group: { _id: null, total: { $sum: '$bagCount' } } },
      ])
      .exec();

    return (result[0] as { total?: number } | undefined)?.total ?? 0;
  }

  async getAllTimeBagsSaved(scope: SalesScope): Promise<number> {
    const bagsSaved = await this.countBagsSaved(scope);
    return bagsSaved;
  }

  // ── ESG Tier ─────────────────────────────────────────────────────────────

  async getEsgTier(scope: SalesScope): Promise<EsgTierResponse> {
    const bagsSaved = await this.countBagsSaved(scope);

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

  /**
   * The target is the caller's own row (`goalHolderId`); the progress is
   * counted over `scope`. For a merchant both are the merchant. A location
   * manager keeps their own target, so setting it never changes the one the
   * owner sees, while the progress counts their assigned shop's orders.
   */
  async getMonthlyGoal(goalHolderId: string, scope: SalesScope): Promise<MonthlyGoalResponse> {
    const goal = await this.getOrCreateGoal(goalHolderId);

    // The Tunis month. The server's zone (UTC in production) started it an
    // hour late and labelled the first hour of the 1st with the month before.
    const now = new Date();
    const startOfMonth = TimezoneUtil.getStartOfMonth(now);
    // Never null: `now` is a valid date by construction.
    const monthLabel = TimezoneUtil.getCalendarMonth(now) ?? '';

    const currentMonthBags = await this.countBagsSaved(scope, startOfMonth);
    const targetBags = goal.targetBagsPerMonth;
    const progressPercentage = Math.min(Math.round((currentMonthBags / targetBags) * 100), 100);
    const treesEquivalent = Math.max(1, Math.round(bagImpact(currentMonthBags).treeYears));

    return {
      targetBagsPerMonth: targetBags,
      currentMonthBags,
      progressPercentage,
      month: monthLabel,
      treesEquivalent,
    };
  }

  async updateMonthlyGoal(
    goalHolderId: string,
    targetBagsPerMonth: number,
    scope: SalesScope,
  ): Promise<MonthlyGoalResponse> {
    await this.goalModel
      .findOneAndUpdate(
        { merchantId: new Types.ObjectId(goalHolderId) },
        { targetBagsPerMonth },
        { upsert: true, new: true },
      )
      .exec();

    return this.getMonthlyGoal(goalHolderId, scope);
  }

  // ── Carbon metrics ────────────────────────────────────────────────────────

  async getCarbonMetrics(scope: SalesScope, startDate?: Date): Promise<CarbonMetricsResponse> {
    const bagsSaved = await this.countBagsSaved(scope, startDate);
    const foodWeightKg = bagsSaved * AVG_KG_PER_BAG;
    // The admin platform figures derive from the same function and rounding.
    const impact = bagImpact(bagsSaved);
    const carbonKgAvoided = impact.co2Kg;
    const waterLitersAvoided = impact.waterLitres;
    const packagingKgSaved =
      Math.round(foodWeightKg * SUSTAINABILITY_FACTORS.packagingReduction * 10) / 10;
    const energyKwhSaved =
      Math.round(foodWeightKg * SUSTAINABILITY_FACTORS.energySavings * 10) / 10;
    const carKmEquivalent = impact.carKm;
    const treesEquivalent = Math.max(1, Math.round(impact.treeYears));

    const periodLabel = sinceLabel(startDate);

    return {
      bagsSaved,
      foodWeightKg: impact.foodKg,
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

  async getSocialImpact(scope: SalesScope, startDate?: Date): Promise<SocialImpactResponse> {
    const bagsSaved = await this.countBagsSaved(scope, startDate);
    const impact = bagImpact(bagsSaved);
    const foodWeightKg = impact.foodKg;
    const mealsDistributed = impact.meals;
    const peopleServedEstimate = Math.round(mealsDistributed / BAG_IMPACT.mealsPerPersonPerDay);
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
