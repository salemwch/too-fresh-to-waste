/**
 * Report a problem with an order (`.claude/work/order-issue-reports.md`).
 *
 * One column, top to bottom: what this is (title + "our team replies by
 * email"), the reasons this order can be reported for, a text box, one photo,
 * and a single primary action. The button stays disabled until the report is
 * one the server will accept, with a line saying what is still missing.
 *
 * States, in the order they win:
 *   order loading -> loading       order failed -> error with retry
 *   report sent   -> thank-you     report lookup loading -> loading
 *   already sent  -> "already reported"
 *   no reason open (window closed, wrong status, or the server refused this
 *   order as out of window) -> "no longer possible"
 *   otherwise     -> the form, with an inline translated error after a failure
 *
 * The reasons are re-read against the clock (`useOrderSupportState`): at the
 * moment the window closes, on focus, and once more on submit, so the form
 * never sends a reason the shared rule refuses at that moment. A picked reason
 * that drops out of the list is cleared, with a line saying so.
 *
 * Every rule comes from `@foodwaste/shared`; the backend re-checks all of it.
 */

import {
  checkOrderIssueEligibility,
  isOrderIssuePhotoRequired,
  ORDER_ISSUE_DESCRIPTION_MAX,
  ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
  ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  OrderIssueReason,
} from '@foodwaste/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  launchCamera,
  launchImageLibrary,
  type CameraOptions,
  type ImageLibraryOptions,
  type ImagePickerResponse,
} from 'react-native-image-picker';

import { Button, Card, Icon, Input, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { Freshness } from '@/lib/react-query/freshness';
import { useFloatingTabBarContentInset } from '@/navigation/hooks/useFloatingTabBarInset';
import { serverNow } from '@/services/serverClock';
import { Logger } from '@/utils/logger';

import {
  OrderIssuePhotoField,
  type OrderIssuePhotoProblem,
} from '../components/OrderIssuePhotoField';
import { OrderIssueReasonCard } from '../components/OrderIssueReasonCard';
import { useOrderIssue } from '../hooks/useOrderIssue';
import { useOrderSupportState } from '../hooks/useOrderSupportState';
import { ordersService } from '../services/ordersService';
import { orderIssueErrorCode, orderIssueErrorKey } from '../utils/orderIssueErrors';
import {
  isDescriptionRequired,
  orderIssueFormGap,
  toOrderIssuePhoto,
} from '../utils/orderIssueForm';
import { orderDetailQueryKey, orderIssueQueryKey } from '../utils/orderQueryKeys';

import type { Order } from '../types/order.types';
import type {
  OrderIssueCreated,
  OrderIssuePhoto,
  OrderIssueSummary,
  ReportOrderIssueInput,
} from '../types/orderIssue.types';
import type { OrdersStackParamList } from '@/navigation/types';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

const { base: sp, sizing } = spacingTokens;

type ReportProblemScreenProps = NativeStackScreenProps<OrdersStackParamList, 'ReportProblem'>;

const NO_REASONS: readonly OrderIssueReason[] = Object.freeze([]);

/** One glyph per reason, all in the shipped Ionicons subset. */
const REASON_ICONS: Readonly<Record<OrderIssueReason, string>> = Object.freeze({
  [OrderIssueReason.SHOP_CLOSED]: 'storefront-outline',
  [OrderIssueReason.NOT_AS_DESCRIBED]: 'bag-handle-outline',
  [OrderIssueReason.WRONG_OR_MISSING_ITEMS]: 'list-outline',
  [OrderIssueReason.FOOD_SAFETY]: 'alert-circle-outline',
  [OrderIssueReason.OTHER]: 'chatbubble-ellipses-outline',
});

/**
 * The phone shrinks the photo before upload; the server re-encodes it to WebP
 * and strips its metadata. `compatible` makes iOS hand over a JPEG instead of
 * HEIC. No base64: the file is streamed from its URI.
 */
const CAMERA_OPTIONS: CameraOptions = Object.freeze({
  mediaType: 'photo',
  maxWidth: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  maxHeight: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  quality: 0.8,
  includeBase64: false,
  saveToPhotos: false,
});

const LIBRARY_OPTIONS: ImageLibraryOptions = Object.freeze({
  mediaType: 'photo',
  maxWidth: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  maxHeight: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  quality: 0.8,
  includeBase64: false,
  selectionLimit: 1,
  assetRepresentationMode: 'compatible',
});

const isPickerProblem = (code: string): code is OrderIssuePhotoProblem =>
  code === 'camera_unavailable' || code === 'permission' || code === 'others';

// ---------------------------------------------------------------------------
// Full-screen states (loading, error, thank-you, already reported, closed)
// ---------------------------------------------------------------------------

interface StateViewProps {
  icon: string;
  iconColor: string;
  title: string;
  body: string;
  primaryLabel: string;
  onPrimary: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  testID: string;
}

const StateView: React.FC<StateViewProps> = ({
  icon,
  iconColor,
  title,
  body,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
  testID,
}) => {
  const styles = useStyles();
  return (
    <View style={styles.centered} testID={testID}>
      <Icon
        name={icon}
        family='Ionicons'
        size={sizing.icon['2xl']}
        color={iconColor}
        accessibilityElementsHidden
        importantForAccessibility='no'
      />
      <Text
        variant='title'
        size='lg'
        weight='semibold'
        align='center'
        accessibilityRole='header'
        style={styles.stateTitle}
      >
        {title}
      </Text>
      <Text variant='body' size='md' align='center' style={styles.stateBody}>
        {body}
      </Text>
      <Button variant='primary' size='md' onPress={onPrimary} style={styles.stateAction}>
        {primaryLabel}
      </Button>
      {secondaryLabel !== undefined && onSecondary !== undefined ? (
        <Button variant='ghost' size='sm' onPress={onSecondary}>
          {secondaryLabel}
        </Button>
      ) : null}
    </View>
  );
};

const LoadingView: React.FC = () => {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();
  return (
    <View style={styles.centered} testID='report-problem-loading'>
      <ActivityIndicator
        size='large'
        color={colors.primary}
        accessibilityLabel={t('orderIssue.a11yLoading')}
        accessibilityHint={t('common.a11yLoadingHint')}
      />
    </View>
  );
};

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

export const ReportProblemScreen: React.FC<ReportProblemScreenProps> = ({ navigation, route }) => {
  const { orderId } = route.params;
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();
  const queryClient = useQueryClient();
  const contentStyle = useFloatingTabBarContentInset(styles.scrollContent);

  // Same key as OrderDetails, so arriving from there is a cache hit.
  const orderQuery = useQuery<Order>({
    queryKey: orderDetailQueryKey(orderId),
    queryFn: ({ signal }) => ordersService.getOrderById(orderId, signal),
    staleTime: Freshness.SHORT,
  });
  const { data: order, refetch: refetchOrder } = orderQuery;

  // Re-read when the order changes and when the time moves past a window's
  // close. No countdown here, so no 15-second re-render of the form.
  const { state: support, refresh: refreshClock } = useOrderSupportState(order, {
    countdown: false,
  });

  // The server refused this exact order data as out of window or not
  // eligible. A refetch that changes the order (React Query keeps the same
  // object when nothing changed) lifts it; one that does not means the
  // phone's clock disagrees with the server's, and the server wins.
  const [refusedFor, setRefusedFor] = useState<Order | null>(null);
  const refusedByServer = refusedFor !== null && refusedFor === order;
  const reasons = refusedByServer ? NO_REASONS : support.issueReasons;

  const issueQuery = useOrderIssue(orderId, reasons.length > 0);
  const { refetch: refetchIssue } = issueQuery;

  // Form state
  const [reason, setReason] = useState<OrderIssueReason | null>(null);
  const [reasonDropped, setReasonDropped] = useState(false);
  // A picked reason the order no longer allows (the order moved on, or a
  // window closed) is cleared, and the form says why. Set during render, the
  // React pattern for state that follows other values: no extra commit.
  if (reason !== null && !reasons.includes(reason)) {
    setReason(null);
    setReasonDropped(true);
  }
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<OrderIssuePhoto | null>(null);
  const [photoProblem, setPhotoProblem] = useState<OrderIssuePhotoProblem | null>(null);

  // One report request at a time. `isSending` disables the button from the
  // next render; two taps inside one frame both see the old value, and would
  // send two uploads (the second answering ALREADY_REPORTED). Released when the
  // request settles, so a failure can be retried.
  const sendInFlight = useRef(false);

  const {
    mutate: sendReport,
    isPending: isSending,
    isSuccess: isSent,
    error: sendError,
  } = useMutation<OrderIssueCreated, Error, ReportOrderIssueInput>({
    mutationFn: input => ordersService.reportIssue(orderId, input),
    onSuccess: created => {
      // Seed the lookup OrderDetails reads, so it shows the "reported" card
      // without asking the server again.
      const summary: OrderIssueSummary = {
        reason: created.reason,
        status: created.status,
        createdAt: created.createdAt,
      };
      queryClient.setQueryData(orderIssueQueryKey(orderId), summary);
    },
    onSettled: () => {
      sendInFlight.current = false;
    },
    onError: error => {
      const code = orderIssueErrorCode(error);
      if (code === 'ORDER_ISSUE_ALREADY_REPORTED') {
        // Sent from another device, or a retry after a lost response: the
        // lookup turns this screen into "already reported".
        void queryClient.invalidateQueries({ queryKey: orderIssueQueryKey(orderId) });
      } else if (code === 'ORDER_ISSUE_WINDOW_CLOSED' || code === 'ORDER_ISSUE_NOT_ELIGIBLE') {
        // Server truth: close the form for this order data now, and refetch
        // the order and the report so a changed order reopens it correctly.
        setRefusedFor(order ?? null);
        void queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(orderId) });
        void queryClient.invalidateQueries({ queryKey: orderIssueQueryKey(orderId) });
      }
    },
  });

  const photoRequired = reason !== null && isOrderIssuePhotoRequired(reason);
  const descriptionRequired = isDescriptionRequired(reason);
  const gap = orderIssueFormGap({ reason, description, hasPhoto: photo !== null });

  // -------------------------------------------------------------------------
  // Handlers (stable, for the memoised children)
  // -------------------------------------------------------------------------

  const handlePickerResponse = useCallback((response: ImagePickerResponse) => {
    if (response.didCancel === true) return;
    if (response.errorCode) {
      // The native message is logged; it is not written for users.
      Logger.warn('[ReportProblem] Image picker failed', {
        code: response.errorCode,
        message: response.errorMessage,
      });
      setPhotoProblem(isPickerProblem(response.errorCode) ? response.errorCode : 'others');
      return;
    }
    const result = toOrderIssuePhoto(response.assets?.[0]);
    if (result.ok) {
      setPhoto(result.photo);
      setPhotoProblem(null);
    } else {
      setPhotoProblem(result.problem);
    }
  }, []);

  const handlePickerFailure = useCallback((error: unknown) => {
    Logger.warn('[ReportProblem] Image picker threw', {
      message: error instanceof Error ? error.message : String(error),
    });
    setPhotoProblem('others');
  }, []);

  const handleTakePhoto = useCallback(() => {
    launchCamera(CAMERA_OPTIONS).then(handlePickerResponse).catch(handlePickerFailure);
  }, [handlePickerResponse, handlePickerFailure]);

  const handleChooseFromGallery = useCallback(() => {
    launchImageLibrary(LIBRARY_OPTIONS).then(handlePickerResponse).catch(handlePickerFailure);
  }, [handlePickerResponse, handlePickerFailure]);

  const handleRemovePhoto = useCallback(() => {
    setPhoto(null);
    setPhotoProblem(null);
  }, []);

  const handleSelectReason = useCallback((next: OrderIssueReason) => {
    setReason(next);
    setReasonDropped(false);
  }, []);

  const handleSubmit = useCallback(() => {
    if (order === undefined || reason === null || gap !== null) return;
    if (isSending || sendInFlight.current) return;
    // The last timer may have fired late (the app was in the background):
    // check against the time now, and if the reason has closed, re-read the
    // clock instead of sending, which clears it or closes the form.
    if (!checkOrderIssueEligibility(order, reason, serverNow()).eligible) {
      refreshClock();
      return;
    }
    const trimmed = description.trim();
    sendInFlight.current = true;
    sendReport({
      reason,
      ...(trimmed !== '' ? { description: trimmed } : {}),
      ...(photo ? { photo } : {}),
    });
  }, [order, reason, gap, isSending, refreshClock, description, photo, sendReport]);

  const handleBack = useCallback(() => navigation.goBack(), [navigation]);
  const handleRetryOrder = useCallback(() => {
    void refetchOrder();
  }, [refetchOrder]);
  const handleRetryIssue = useCallback(() => {
    void refetchIssue();
  }, [refetchIssue]);

  // -------------------------------------------------------------------------
  // States
  // -------------------------------------------------------------------------

  if (orderQuery.isLoading) return <LoadingView />;

  if (!order) {
    return (
      <StateView
        testID='report-problem-load-error'
        icon='alert-circle-outline'
        iconColor={colors.error}
        title={t('orderIssue.loadErrorTitle')}
        body={t('orderIssue.loadErrorBody')}
        primaryLabel={t('common.retry')}
        onPrimary={handleRetryOrder}
        secondaryLabel={t('common.goBack')}
        onSecondary={handleBack}
      />
    );
  }

  if (isSent) {
    return (
      <StateView
        testID='report-problem-success'
        icon='checkmark-circle'
        iconColor={colors.success}
        title={t('orderIssue.successTitle')}
        body={t('orderIssue.successBody')}
        primaryLabel={t('orderIssue.backToOrder')}
        onPrimary={handleBack}
      />
    );
  }

  if (reasons.length > 0 && issueQuery.isLoading) return <LoadingView />;

  if (issueQuery.data != null) {
    return (
      <StateView
        testID='report-problem-already-reported'
        icon='mail-outline'
        iconColor={colors.primary}
        title={t('orderIssue.alreadyReportedTitle')}
        body={t('orderIssue.alreadyReportedBody')}
        primaryLabel={t('orderIssue.backToOrder')}
        onPrimary={handleBack}
      />
    );
  }

  if (reasons.length === 0) {
    return (
      <StateView
        testID='report-problem-unavailable'
        icon='time-outline'
        iconColor={colors.onSurfaceVariant}
        title={t('orderIssue.unavailableTitle')}
        // After a refusal, the server's reason in the app's words; otherwise
        // the general rule.
        body={
          refusedByServer && sendError
            ? t(orderIssueErrorKey(sendError), { min: ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER })
            : t('orderIssue.unavailableBody')
        }
        primaryLabel={t('orderIssue.backToOrder')}
        onPrimary={handleBack}
      />
    );
  }

  // A failed lookup leaves the form usable (the server refuses a duplicate
  // with a translated error), but says so and offers a retry.
  const lookupFailed = issueQuery.isError;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView
        style={styles.flex}
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps='handled'
        showsVerticalScrollIndicator={false}
        testID='report-problem-form'
      >
        <View style={styles.intro}>
          <Text variant='title' size='xl' weight='bold' accessibilityRole='header'>
            {t('orderIssue.title')}
          </Text>
          <Text variant='body' size='md' style={styles.muted}>
            {t('orderIssue.subtitle')}
          </Text>
        </View>

        {lookupFailed ? (
          <Card style={styles.notice} testID='report-problem-lookup-failed'>
            <Text variant='body' size='sm' style={styles.muted}>
              {t('orderIssue.lookupFailed')}
            </Text>
            <Button variant='ghost' size='sm' onPress={handleRetryIssue}>
              {t('common.retry')}
            </Button>
          </Card>
        ) : null}

        <View style={styles.section}>
          <Text variant='title' size='md' weight='semibold' accessibilityRole='header'>
            {t('orderIssue.reasonsLabel')}
          </Text>
          {reasonDropped ? (
            <Card style={styles.notice} testID='order-issue-reason-dropped'>
              <Text variant='body' size='sm' style={styles.muted} accessibilityLiveRegion='polite'>
                {t('orderIssue.reasonNoLongerAvailable')}
              </Text>
            </Card>
          ) : null}
          <View accessibilityRole='radiogroup' style={styles.reasons}>
            {reasons.map(r => (
              <OrderIssueReasonCard
                key={r}
                reason={r}
                icon={REASON_ICONS[r]}
                label={t(`orderIssue.reasons.${r}.label`)}
                hint={t(`orderIssue.reasons.${r}.hint`)}
                selected={reason === r}
                disabled={isSending}
                onSelect={handleSelectReason}
              />
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Input
            label={
              descriptionRequired
                ? t('orderIssue.descriptionLabelRequired')
                : t('orderIssue.descriptionLabel')
            }
            placeholder={t('orderIssue.descriptionPlaceholder')}
            value={description}
            onChangeText={setDescription}
            maxLength={ORDER_ISSUE_DESCRIPTION_MAX}
            multiline
            textAlignVertical='top'
            editable={!isSending}
            inputStyle={styles.textArea}
            {...(descriptionRequired
              ? {
                  helperText: t('orderIssue.descriptionHintOther', {
                    min: ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
                  }),
                }
              : {})}
            testID='order-issue-description'
          />
          <Text variant='body' size='sm' style={styles.counter} testID='order-issue-counter'>
            {t('orderIssue.descriptionCounter', {
              length: description.length,
              max: ORDER_ISSUE_DESCRIPTION_MAX,
            })}
          </Text>
        </View>

        <View style={styles.section}>
          <OrderIssuePhotoField
            photo={photo}
            required={photoRequired}
            problem={photoProblem}
            disabled={isSending}
            onTakePhoto={handleTakePhoto}
            onChooseFromGallery={handleChooseFromGallery}
            onRemove={handleRemovePhoto}
          />
        </View>

        {sendError ? (
          <Card style={styles.errorCard} testID='report-problem-send-error'>
            <View style={styles.errorRow} accessibilityLiveRegion='polite'>
              <Icon
                name='alert-circle-outline'
                family='Ionicons'
                size={sizing.icon.lg}
                color={colors.error}
                accessibilityElementsHidden
                importantForAccessibility='no'
              />
              <View style={styles.flex}>
                <Text variant='body' size='md' weight='semibold'>
                  {t('orderIssue.errorTitle')}
                </Text>
                <Text
                  variant='body'
                  size='sm'
                  style={styles.muted}
                  testID='report-problem-error-text'
                >
                  {t(orderIssueErrorKey(sendError), { min: ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER })}
                </Text>
              </View>
            </View>
          </Card>
        ) : null}

        <Button
          variant='primary'
          size='lg'
          fullWidth
          onPress={handleSubmit}
          disabled={gap !== null || isSending}
          loading={isSending}
          style={styles.submit}
          testID='order-issue-submit'
        >
          {sendError && gap === null ? t('common.tryAgain') : t('orderIssue.submit')}
        </Button>
        {gap !== null ? (
          <Text
            variant='body'
            size='sm'
            align='center'
            style={styles.muted}
            testID='order-issue-gap'
          >
            {t(`orderIssue.gap.${gap}`, { min: ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER })}
          </Text>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    flex: {
      flex: 1,
    },
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    scrollContent: {
      padding: sp.md,
      gap: sp.lg,
    },
    centered: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: sp.lg,
      gap: sp.sm,
      backgroundColor: c.background,
    },
    stateTitle: {
      marginTop: sp.sm,
      color: c.onSurface,
    },
    stateBody: {
      color: c.onSurfaceVariant,
    },
    stateAction: {
      marginTop: sp.md,
    },
    intro: {
      gap: sp.xs,
    },
    muted: {
      color: c.onSurfaceVariant,
    },
    notice: {
      padding: sp.md,
      gap: sp.xs,
    },
    section: {
      gap: sp.sm,
    },
    reasons: {
      gap: sp.sm,
    },
    textArea: {
      minHeight: sp['5xl'],
    },
    counter: {
      alignSelf: 'flex-end',
      color: c.onSurfaceVariant,
    },
    errorCard: {
      padding: sp.md,
      borderWidth: 1,
      borderColor: c.error,
      backgroundColor: c.errorContainer,
    },
    errorRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: sp[3],
    },
    submit: {
      marginTop: sp.sm,
    },
  }),
);
