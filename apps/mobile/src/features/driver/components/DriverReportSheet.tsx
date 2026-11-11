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
 *
 * Each report carries a `clientReportId` made when the sheet opens. Every retry
 * sends the same one, so a report whose answer was lost (a timeout, the
 * network) is recognised by the API instead of filed twice. A new id is made
 * after a report is recorded, when the sheet opens again, and when the API says
 * the id is already used on another order. If the order is no longer the
 * driver's (404 DRIVER_ORDER_NOT_YOURS) the sheet says so and closes: sending
 * again cannot succeed, and the hook re-reads the active order.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Input, Text } from '@/design-system/components/atoms';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { randomUuidV4 } from '@/utils/randomUuid';
import { showErrorToast } from '@/utils/toast';

import { useSendDriverReport } from '../hooks/useDriverOrders';
import type { DriverReportReason } from '../services/driver.service';
import {
  canSendReport,
  isReportIdReused,
  isReportOrderGone,
  REPORT_LIMIT_KEY,
  REPORT_ORDER_GONE_KEY,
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
  // One report, one id, kept across its retries. Made on open, not per tap.
  const clientReportIdRef = useRef('');

  useEffect(() => {
    if (visible) {
      clientReportIdRef.current = randomUuidV4();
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
      {
        orderId,
        clientReportId: clientReportIdRef.current,
        reason,
        ...(trimmed ? { note: trimmed } : {}),
      },
      {
        onSuccess: () => {
          sendingRef.current = false;
          // Recorded: the next report is another one.
          clientReportIdRef.current = randomUuidV4();
          onSent();
        },
        onError: error => {
          sendingRef.current = false;
          if (isReportOrderGone(error)) {
            showErrorToast(t(REPORT_ORDER_GONE_KEY));
            onClose();
            return;
          }
          // Only a new id can succeed; the answers stay for the next tap.
          if (isReportIdReused(error)) clientReportIdRef.current = randomUuidV4();
          setErrorKey(reportErrorKey(error));
        },
      },
    );
  }, [note, onClose, onSent, orderId, reason, sendReport, t]);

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
