import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  DEFAULT_MONTHLY_BAG_TARGET,
  MerchantGoal,
  MerchantGoalDocument,
} from '../schemas/merchant-goal.schema';
import {
  BAG_IMPACT,
  SUSTAINABILITY_FACTORS,
} from '../../analytics/constants/sustainability.constants';
import {
  impactFromTotals,
  type BagImpact,
  type ImpactTotals,
} from '../../analytics/utils/bag-impact.util';
import {
  orderLineImpactStages,
  type OrderLineImpact,
} from '../../analytics/utils/order-line-impact.pipeline';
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

// Food, CO2 and water are summed from each order line's stored impact
// (`orderLineImpactStages`, shared with platform analytics) and rounded by
// `impactFromTotals`, the rule every impact surface uses. The display factors
// (meals, value, trees) are BAG_IMPACT's, see it for the methodology and its sources.
const TND_VALUE_PER_KG = BAG_IMPACT.tndValuePerKg;

/** Bags and the raw (unrounded) impact of a scope's fulfilled orders. */
interface ScopeImpactTotals extends ImpactTotals {
  bags: number;
}

const NO_IMPACT: ScopeImpactTotals = { bags: 0, foodKg: 0, co2Kg: 0, waterLitres: 0 };

/**
 * The scope's orders whose food reached the customer, not deleted, optionally
 * since a date: what every impact figure and the customers served count. Null
 * for a scope that matches no store.
 */
function fulfilledMatch(scope: SalesScope, since?: Date): Record<string, unknown> | null {
  const scoped = scopeMatch(scope);
  if (!scoped) {
    return null;
  }
  return {
    ...scoped,
    status: { $in: FULFILLED_STATUSES },
    isDeleted: { $ne: true },
    ...(since ? { createdAt: { $gte: since } } : {}),
  };
}

/** The all-time impact of a scope's fulfilled orders, rounded for display. */
export interface ScopeImpact extends BagImpact {
  bagsSaved: number;
}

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

  // ── Bags and impact ───────────────────────────────────────────────────────

  /**
   * Bags, food, CO2 and water of the scope's fulfilled orders, from `since`
   * when given: the one aggregation every figure on the page is built from, so
   * they cannot disagree. Bags are the sum of `items.quantity`; the weights are
   * each line's stored impact (`orderLineImpactStages`), never an average bag.
   * The scope is `salesScopeForRequest`'s, the one the earnings summary, chart
   * and payments read, so a location manager counts their assigned shop's
   * orders (whose `merchantId` is the owner, never the manager). A scope that
   * names no one counts nothing, never every order.
   */
  private async impactTotals(scope: SalesScope, since?: Date): Promise<ScopeImpactTotals> {
    const fulfilled = fulfilledMatch(scope, since);
    if (!fulfilled) {
      return NO_IMPACT;
    }

    const [result] = await this.orderModel
      .aggregate<ScopeImpactTotals>([
        { $match: fulfilled },
        ...orderLineImpactStages(),
        {
          $group: {
            _id: null,
            bags: { $sum: '$bags' satisfies `$${keyof OrderLineImpact}` },
            foodKg: { $sum: '$foodKg' satisfies `$${keyof OrderLineImpact}` },
            co2Kg: { $sum: '$co2Kg' satisfies `$${keyof OrderLineImpact}` },
            waterLitres: { $sum: '$waterLitres' satisfies `$${keyof OrderLineImpact}` },
          },
        },
        { $project: { _id: 0 } },
      ])
      .exec();

    return result ?? NO_IMPACT;
  }

  /**
   * People the scope served, all time: distinct customers of the orders the
   * impact counts (`FULFILLED_STATUSES`), so the food reached each of them.
   * Not the earnings population, which also counts a delivery still with the
   * driver or failed after pickup.
   */
  async getCustomersServed(scope: SalesScope): Promise<number> {
    const fulfilled = fulfilledMatch(scope);
    if (!fulfilled) {
      return 0;
    }
    const [row] = await this.orderModel
      .aggregate<{ customers: number }>([
        { $match: { ...fulfilled, customerId: { $ne: null } } },
        { $group: { _id: '$customerId' } },
        { $count: 'customers' },
      ])
      .exec();
    return row?.customers ?? 0;
  }

  async getAllTimeBagsSaved(scope: SalesScope): Promise<number> {
    const { bags } = await this.impactTotals(scope);
    return bags;
  }

  /**
   * The scope's all-time impact (every fulfilled order), rounded by the rule
   * every impact surface shares: what a public store profile shows.
   */
  async getImpact(scope: SalesScope): Promise<ScopeImpact> {
    const totals = await this.impactTotals(scope);
    return { bagsSaved: totals.bags, ...impactFromTotals(totals) };
  }

  // ── ESG Tier ─────────────────────────────────────────────────────────────

  async getEsgTier(scope: SalesScope): Promise<EsgTierResponse> {
    const { bags: bagsSaved } = await this.impactTotals(scope);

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

  /**
   * The target is the caller's own row (`goalHolderId`); the progress is
   * counted over `scope`. For a merchant both are the merchant. A location
   * manager keeps their own target, so setting it never changes the one the
   * owner sees, while the progress counts their assigned shop's orders.
   */
  async getMonthlyGoal(goalHolderId: string, scope: SalesScope): Promise<MonthlyGoalResponse> {
    // A read never writes (owner, 2026-11-14): no row yet means the default
    // target, and the row is created by the first PATCH.
    const goal = await this.goalModel
      .findOne({ merchantId: new Types.ObjectId(goalHolderId) })
      .select('targetBagsPerMonth')
      .lean()
      .exec();

    // The Tunis month. The server's zone (UTC in production) started it an
    // hour late and labelled the first hour of the 1st with the month before.
    const now = new Date();
    const startOfMonth = TimezoneUtil.getStartOfMonth(now);
    // Never null: `now` is a valid date by construction.
    const monthLabel = TimezoneUtil.getCalendarMonth(now) ?? '';

    const month = await this.impactTotals(scope, startOfMonth);
    const currentMonthBags = month.bags;
    const targetBags = goal?.targetBagsPerMonth ?? DEFAULT_MONTHLY_BAG_TARGET;
    const progressPercentage = Math.min(Math.round((currentMonthBags / targetBags) * 100), 100);
    const treesEquivalent = Math.max(1, Math.round(impactFromTotals(month).treeYears));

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
    const totals = await this.impactTotals(scope, startDate);
    const bagsSaved = totals.bags;
    // Packaging and energy from the unrounded food weight, as before.
    const foodWeightKg = totals.foodKg;
    // Every impact surface rounds through the same function.
    const impact = impactFromTotals(totals);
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
    const totals = await this.impactTotals(scope, startDate);
    const bagsSaved = totals.bags;
    const impact = impactFromTotals(totals);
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
