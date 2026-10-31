/**
 * "Alerts for this offer": mutes or unmutes the "saved offer is back" push for
 * this one saved offer. Shown only when the offer is saved, the person has
 * said yes to those alerts, and the favourite's alerts have loaded: a loading
 * or failed read shows no row rather than a switch that cannot work. Mounted by
 * OfferDetails only while the heart says saved.
 */
import React, { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Switch, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useOfferAlerts, useSetOfferAlerts } from '@/features/favorites/hooks/useOfferAlerts';
import { useFavoriteBackConsent } from '@/features/notifications/hooks/useFavoriteBackConsent';

const { base: sp, touchTarget } = spacingTokens;
const { base } = colorTokens;

interface OfferAlertsRowProps {
  readonly offerId: string;
}

const OfferAlertsRowComponent: React.FC<OfferAlertsRowProps> = ({ offerId }) => {
  const { t } = useTranslation();
  const consent = useFavoriteBackConsent();
  const granted = consent.data?.status === 'granted';
  const { data: alerts } = useOfferAlerts(offerId, granted);
  const { mutate, isPending } = useSetOfferAlerts(offerId);
  const favoriteId = alerts?.favoriteId;

  const onValueChange = useCallback(
    (pushNotifications: boolean) => {
      if (favoriteId === undefined) return;
      mutate({ favoriteId, pushNotifications });
    },
    [favoriteId, mutate],
  );

  if (!granted || alerts == null) return null;

  const title = t('favoriteBack.offerAlerts.title');
  const hint = t('favoriteBack.offerAlerts.body');
  return (
    <View style={styles.row} testID='offer-alerts-row'>
      <View style={styles.text} importantForAccessibility='no-hide-descendants'>
        <Text variant='body.medium' weight='semibold' style={styles.title}>
          {title}
        </Text>
        <Text variant='body.small' style={styles.hint}>
          {hint}
        </Text>
      </View>
      <Switch
        testID='offer-alerts-switch'
        accessibilityRole='switch'
        accessibilityLabel={title}
        accessibilityHint={hint}
        accessibilityState={{ checked: alerts.pushNotifications, disabled: isPending }}
        value={alerts.pushNotifications}
        disabled={isPending}
        onValueChange={onValueChange}
        trackColor={TRACK}
        thumbColor={base.neutral[0]}
        ios_backgroundColor={base.neutral[300]}
      />
    </View>
  );
};

export const OfferAlertsRow = memo(OfferAlertsRowComponent);

const TRACK = { false: base.neutral[300], true: base.primary[500] } as const;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    minHeight: touchTarget.large,
    marginTop: sp.md,
  },
  text: { flex: 1, minWidth: 0 },
  title: { color: base.neutral[900] },
  hint: { color: base.neutral[700] },
});
