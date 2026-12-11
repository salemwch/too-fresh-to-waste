/**
 * PendingGiftsBadge - the small red number on the Profile tab: how many of
 * the customer's gifts wait for their goal (owner, 2026-12-11). The Profile
 * card's notice and the goal choice are one tap away from there.
 *
 * Self-contained, like VotingLiveDot: it reads the waiting gifts itself, so
 * the tab bar only places it. Nothing waits, still loading, failed, or not a
 * consumer: it renders `fallback` instead (the tab bar passes the live-vote
 * dot), so when both apply the number wins and only one mark sits on the icon.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';

import { Badge } from '@/design-system/components/atoms';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { usePendingDonations } from '../hooks/useDonations';

const { base: sp } = spacingTokens;

/** DESIGN.md §13.7: badge counts cap at 99+. */
const MAX_SHOWN = 99;

interface PendingGiftsBadgeProps {
  /** What the icon carries when no gift waits. */
  fallback?: React.ReactNode;
}

export const PendingGiftsBadge: React.FC<PendingGiftsBadgeProps> = ({ fallback = null }) => {
  const { t } = useTranslation();
  const { data } = usePendingDonations();
  const count = data?.count ?? 0;

  if (count <= 0) return <>{fallback}</>;

  return (
    <Badge
      variant='error'
      size='sm'
      label={count > MAX_SHOWN ? `${MAX_SHOWN}+` : count}
      style={styles.badge}
      accessibilityLabel={t('donations.choice.badgeA11y', { count })}
      accessibilityHint={t('common.a11yOpensDetailsHint')}
      testID='pending-gifts-badge'
    />
  );
};

PendingGiftsBadge.displayName = 'PendingGiftsBadge';

const styles = StyleSheet.create({
  /** Over the icon's top end corner; `insetInlineEnd` mirrors under RTL. */
  badge: {
    position: 'absolute',
    top: -sp.sm,
    insetInlineEnd: -sp.md,
  },
});
