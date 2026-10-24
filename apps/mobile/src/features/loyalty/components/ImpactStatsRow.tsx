/**
 * ImpactStatsRow
 * Three white mini-cards: Bags Saved, kg CO₂ Saved, Liters Water.
 * Design: bold teal number + label + sublabel on white rounded cards.
 *
 * Calculations (1 bag ≈ 1 kg of food by default):
 *   CO₂  = totalKg × 2.5 kg CO₂e   (WRAP / FAO average for mixed food waste)
 *   Water = totalKg × 810 L          (Water Footprint Network global average)
 *
 * Uses `totalBagsSaved` (actual bag count across all orders).
 * Falls back to `totalOrdersCount` for accounts created before the migration.
 */

import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Platform } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

interface ImpactStatsRowProps {
  totalBagsSaved: number;
}

/** Default weight per surprise bag (kg) — used when offer has no estimatedWeight */
const DEFAULT_WEIGHT_PER_BAG_KG = 1;

/** 1 kg of food waste avoided = 2.7 kg CO₂e (WRAP UK / FAO) */
const CO2_PER_KG = 2.5;

/** 1 kg of food waste avoided = 810 L virtual water (Water Footprint Network) */
const WATER_PER_KG = 810;

/** Format large numbers (e.g. 34000 → "34.0K") */
/**
 * 2430 -> "2.4K", "2,4 k", "2.4 ألف": the reader's own short form. A hand-made
 * "K" was English in every language.
 */
function formatCompact(n: number, language: string): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(
    n,
  );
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

const ImpactStatsRowComponent: React.FC<ImpactStatsRowProps> = ({ totalBagsSaved }) => {
  const { t, i18n } = useTranslation();
  const totalWeightKg = totalBagsSaved * DEFAULT_WEIGHT_PER_BAG_KG;
  const co2Saved = Math.round(totalWeightKg * CO2_PER_KG);
  const waterSaved = Math.round(totalWeightKg * WATER_PER_KG);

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
        variant='body'
        size='xs'
        weight='semibold'
        transform='uppercase'
        style={styles.sectionLabel}
      >
        {t('loyalty.impact.header')}
      </Text>
      <View style={styles.row}>
        {cards.map(card => (
          <View key={card.id} style={styles.card}>
            <Text variant='headline' size='lg' weight='bold' style={styles.value}>
              {card.value}
            </Text>
            <Text variant='body' size='sm' weight='medium' style={styles.label}>
              {card.label}
            </Text>
            <Text variant='body' size='xs' color='secondary'>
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
    letterSpacing: 1,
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
