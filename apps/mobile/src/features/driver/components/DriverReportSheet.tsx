/**
 * DriverReportSheet - "Report a problem" on the way, without ending the
 * delivery (`POST /drivers/orders/:id/reports`). The order keeps its status;
 * the team sees the report, where the driver was, and how far from the
 * customer's pin and the store.
 *
 * Not ReportProblemSheet, which is "Can't complete delivery": that one fails
 * the order and books the float's loss.
 *
 * Sending takes one GPS fix first, which the API requires. With no fix (the
 * location refused or none came) nothing is sent and the sheet says why, with
 * the button to try again. Every refusal is said here, translated, and the
 * answers stay so the driver can send them again.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Input, Text } from '@/design-system/components/atoms';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { useSendDriverReport } from '../hooks/useDriverOrders';
import type { DriverReportReason } from '../services/driver.service';
import {
  canSendReport,
  REPORT_LIMIT_KEY,
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  reportErrorKey,
  reportNoteRequired,
  type ReportErrorKey,
} from '../utils/driverReport';

import { DriverChoice } from './DriverChoice';
import { DriverSheet } from './DriverSheet';

const { base: sp } = spacingTokens;

export interface DriverReportSheetProps {
  visible: boolean;
  orderId: string;
  onClose: () => void;
  /** The report was recorded: the screen closes the sheet and says so. */
  onSent: () => void;
}

export const DriverReportSheet: React.FC<DriverReportSheetProps> = ({
  visible,
  orderId,
  onClose,
  onSent,
}) => {
  const { t } = useTranslation();
  const { mutate: sendReport, isPending, reset } = useSendDriverReport();
  const [reason, setReason] = useState<DriverReportReason | null>(null);
  const [note, setNote] = useState('');
  const [errorKey, setErrorKey] = useState<ReportErrorKey | null>(null);
  // isPending flips on the next render only: two taps in one frame would both
  // pass the disabled check and file two reports.
  const sendingRef = useRef(false);

  useEffect(() => {
    if (visible) {
      setReason(null);
      setNote('');
      setErrorKey(null);
      reset();
    }
  }, [visible, reset]);

  const noteRequired = reportNoteRequired(reason);
  // The limit is per order: sending again cannot succeed.
  const limitReached = errorKey === REPORT_LIMIT_KEY;
  const canSend = canSendReport(reason, note) && !isPending && !limitReached;

  const submit = useCallback(() => {
    if (sendingRef.current || reason === null || !canSendReport(reason, note)) return;
    sendingRef.current = true;
    setErrorKey(null);
    const trimmed = note.trim();
    sendReport(
      { orderId, reason, ...(trimmed ? { note: trimmed } : {}) },
      {
        onSuccess: () => {
          sendingRef.current = false;
          onSent();
        },
        onError: error => {
          sendingRef.current = false;
          setErrorKey(reportErrorKey(error));
        },
      },
    );
  }, [note, onSent, orderId, reason, sendReport]);

  return (
    <DriverSheet
      visible={visible}
      title={t('driver.reportIssueTitle')}
      subtitle={t('driver.reportIssueSubtitle')}
      busy={isPending}
      onClose={onClose}
      footer={
        <>
          {errorKey ? (
            <Text
              variant='body.small'
              color='error'
              accessibilityRole='alert'
              accessibilityLiveRegion='polite'
              testID='driver-report-error'
            >
              {t(errorKey)}
            </Text>
          ) : null}
          <Button
            variant='primary'
            size='lg'
            fullWidth
            onPress={submit}
            disabled={!canSend}
            loading={isPending}
            testID='driver-report-send'
          >
            {errorKey && !limitReached ? t('common.tryAgain') : t('driver.sendReport')}
          </Button>
        </>
      }
    >
      <View accessibilityRole='radiogroup' style={styles.group}>
        {REPORT_REASONS.map(r => (
          <DriverChoice
            key={r}
            label={t(`driver.reportReason${r}`)}
            value={r}
            selected={reason === r}
            onSelect={setReason}
          />
        ))}
      </View>

      {reason ? (
        <Input
          label={noteRequired ? t('driver.reportNoteRequiredLabel') : t('driver.problemNotesLabel')}
          value={note}
          onChangeText={setNote}
          maxLength={REPORT_NOTE_MAX}
          multiline
          testID='driver-report-note'
        />
      ) : null}
    </DriverSheet>
  );
};

DriverReportSheet.displayName = 'DriverReportSheet';

const styles = StyleSheet.create({
  group: {
    gap: sp.xs,
  },
});
