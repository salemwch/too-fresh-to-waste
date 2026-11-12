/**
 * ReportProblemSheet - the delivery cannot be completed after the food was
 * collected (and the merchant paid from the float).
 *
 * Both answers are required by the money model (`deliveryFailure`): why, and
 * what happened to the food. A merchant-fault failure has one allowed
 * outcome - the food goes back and the store returns the money - so the other
 * outcomes are hidden for it rather than rejected after submit. The default
 * outcome is "not decided yet", which books no loss until an admin decides.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Input, Text } from '@/design-system/components/atoms';
import { spacingTokens } from '@/design-system/tokens/spacing';

import {
  allowedRecoveries,
  defaultRecovery,
  FAILURE_REASONS,
  type DeliveryFailureReason,
  type DeliveryRecovery,
} from '../utils/deliveryCash';

import { DriverChoice } from './DriverChoice';
import { DriverSheet } from './DriverSheet';

const { base: sp } = spacingTokens;

export interface ReportProblemSheetProps {
  visible: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (input: {
    reason: DeliveryFailureReason;
    recovery: DeliveryRecovery;
    notes?: string;
  }) => void;
}

export const ReportProblemSheet: React.FC<ReportProblemSheetProps> = ({
  visible,
  isSubmitting,
  onClose,
  onSubmit,
}) => {
  const { t } = useTranslation();
  const [reason, setReason] = useState<DeliveryFailureReason | null>(null);
  const [recovery, setRecovery] = useState<DeliveryRecovery>('RECOVERABLE_PENDING');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (visible) {
      setReason(null);
      setRecovery('RECOVERABLE_PENDING');
      setNotes('');
    }
  }, [visible]);

  const chooseReason = useCallback((next: DeliveryFailureReason) => {
    setReason(next);
    // Keep a still-allowed choice; otherwise fall back to the safe default.
    setRecovery(current =>
      allowedRecoveries(next).includes(current) ? current : defaultRecovery(next),
    );
  }, []);

  const submit = () => {
    if (!reason) return;
    const trimmed = notes.trim();
    onSubmit({ reason, recovery, ...(trimmed ? { notes: trimmed } : {}) });
  };

  return (
    <DriverSheet
      visible={visible}
      title={t('driver.reportProblemTitle')}
      subtitle={t('driver.reportProblemSubtitle')}
      busy={isSubmitting}
      onClose={onClose}
      footer={
        <Button
          variant='danger'
          size='lg'
          fullWidth
          onPress={submit}
          disabled={!reason || isSubmitting}
          loading={isSubmitting}
        >
          {t('driver.sendReport')}
        </Button>
      }
    >
      <View accessibilityRole='radiogroup' style={styles.group}>
        {FAILURE_REASONS.map(r => (
          <DriverChoice
            key={r}
            label={t(`driver.reason${r}`)}
            value={r}
            selected={reason === r}
            onSelect={chooseReason}
          />
        ))}
      </View>

      {reason ? (
        <>
          <Text variant='sectionTitle' accessibilityRole='header'>
            {t('driver.foodOutcomeTitle')}
          </Text>
          <View accessibilityRole='radiogroup' style={styles.group}>
            {allowedRecoveries(reason).map(r => (
              <DriverChoice
                key={r}
                label={t(`driver.recovery${r}`)}
                value={r}
                selected={recovery === r}
                onSelect={setRecovery}
              />
            ))}
          </View>
          <Input
            label={t('driver.problemNotesLabel')}
            value={notes}
            onChangeText={setNotes}
            maxLength={500}
            multiline
          />
        </>
      ) : null}
    </DriverSheet>
  );
};

ReportProblemSheet.displayName = 'ReportProblemSheet';

const styles = StyleSheet.create({
  group: {
    gap: sp.xs,
  },
});
