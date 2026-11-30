/**
 * ImpactStatsRow
 * Three white mini-cards: Bags Saved, kg CO₂ Saved, Liters Water.
 * Design: bold teal number + label + sublabel on white rounded cards.
 *
 * CO₂ and water: the account's `impact` (`GET /loyalty/account`), the stored
 * impact of the lines of the customer's fulfilled orders, as every other
 * surface about real orders counts it. A backend older than that field sends
 * none; then, and only then, bags × the per-bag estimate (`IMPACT_PER_BAG`,
 * 1 kg of food: 2.5 kg CO₂e and 190 L of blue water, FAO 2013). The same
 * estimate stands in for any one figure missing or not a finite number.
 *
 * Uses `totalBagsSaved` (actual bag count across all orders).
 * Falls back to `totalOrdersCount` for accounts created before the migration.
 */

import { IMPACT_PER_BAG } from '@foodwaste/shared';

import type { LoyaltyAccountImpact } from '../types/loyalty.types';
import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Platform } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

interface ImpactStatsRowProps {
  totalBagsSaved: number;
  /** The account's impact from its stored order lines; absent from an older backend. */
  impact?: LoyaltyAccountImpact | undefined;
}

/**
 * 2430 -> "2.4K", "2,4 k", "2.4 ألف": the reader's own short form. A hand-made
 * "K" was English in every language.
 */
function formatCompact(n: number, language: string): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(
    n,
  );
}

/**
 * The account's own figure when it is a finite number, else the per-bag
 * estimate for that figure alone: a field missing from the answer, or not a
 * number, never renders NaN.
 */
function figureOr(stored: unknown, estimate: number): number {
  return typeof stored === 'number' && Number.isFinite(stored) ? stored : estimate;
}

interface StatCard {
  /** Stable list key; the label is translated and not a safe key. */
  id: 'bagsCard' | 'co2Card' | 'waterCard';
  value: string;
  label: string;
  sublabel: string;
}

const TEAL = colorTokens.base.primary[500];
const SURFACE = '#FFFFFF';
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const SHADOW = '#000';

const ImpactStatsRowComponent: React.FC<ImpactStatsRowProps> = ({ totalBagsSaved, impact }) => {
  const { t, i18n } = useTranslation();
  const co2Saved = Math.round(figureOr(impact?.co2Kg, totalBagsSaved * IMPACT_PER_BAG.co2Kg));
  const waterSaved = Math.round(
    figureOr(impact?.waterLitres, totalBagsSaved * IMPACT_PER_BAG.waterLitres),
  );

  const cards: StatCard[] = useMemo(
    () => [
      {
        id: 'bagsCard',
        value: String(totalBagsSaved),
        label: t('loyalty.impact.bags', { count: totalBagsSaved }),
        sublabel: t('loyalty.impact.bagsSaved', { count: totalBagsSaved }),
      },
      {
        id: 'co2Card',
        value: `${co2Saved}`,
        label: t('loyalty.impact.co2Unit'),
        sublabel: t('loyalty.impact.co2Saved'),
      },
      {
        id: 'waterCard',
        value: formatCompact(waterSaved, i18n.language),
        label: t('loyalty.impact.liters', { count: waterSaved }),
        sublabel: t('loyalty.impact.water'),
      },
    ],
    [t, i18n.language, totalBagsSaved, co2Saved, waterSaved],
  );

  return (
    <View style={styles.container}>
      <Text
        variant='label.small'
        weight='semibold'
        transform='uppercase'
        style={styles.sectionLabel}
      >
        {t('loyalty.impact.header')}
      </Text>
      <View style={styles.row}>
        {cards.map(card => (
          <View key={card.id} style={styles.card}>
            <Text variant='stat' style={styles.value}>
              {card.value}
            </Text>
            <Text variant='label.medium' style={styles.label}>
              {card.label}
            </Text>
            <Text variant='body.small' color='secondary'>
              {card.sublabel}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

export const ImpactStatsRow = memo(ImpactStatsRowComponent);
ImpactStatsRowComponent.displayName = 'ImpactStatsRow';

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  sectionLabel: {
    color: TEXT_SECONDARY,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
  },
  card: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: SURFACE,
    paddingVertical: 16,
    paddingHorizontal: 8,
    borderRadius: 14,
    ...Platform.select({
      ios: {
        shadowColor: SHADOW,
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.06,
        shadowRadius: 4,
      },
      android: {
        elevation: 2,
      },
    }),
  },
  value: {
    color: TEAL,
    marginBottom: 2,
  },
  label: {
    color: TEXT_PRIMARY,
  },
});
