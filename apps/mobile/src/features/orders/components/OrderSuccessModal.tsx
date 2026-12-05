/**
 * OrderSuccessModal Component
 * Order confirmation modal: the pickup code entry for a pickup order, the
 * code to give the driver for a delivery order.
 *
 * - No green header / success icon / celebratory text
 * - Compact layout that fits without scrolling
 * - Single CTA at the bottom
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { readingGradient } from '@/utils/rtl';
import React, { useCallback, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { View, StyleSheet, Modal, Pressable, TextInput, Platform, ScrollView } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Text, Icon } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { TEXT_INPUT_RESET } from '@/design-system/components/atoms/Input/textInputReset';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { typographyTokens } from '@/design-system/tokens/typography';
import { NotificationAccessCard } from '@/features/notifications/components/NotificationAccessCard';
import { haptic } from '@/utils/haptics';
import { isCompleteHandoverCode, toHandoverCodeInput } from '@/utils/handoverCode';

import { DeliveryCodeFigure } from './DeliveryCodeCard';

import { ordersService } from '../services/ordersService';
import { isPickupError } from '../types/order.types';

import { getEstablishmentName } from '../types/order.types';
import { orderDetailQueryKey } from '../utils/orderQueryKeys';
import {
  canConfirmPickup,
  getPickupErrorKey,
  isOrderExpired,
  visibleDeliveryCode,
  type InlinePickupError,
} from '../utils/orderStatus';

import type { Order } from '../types/order.types';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { MISSING_VALUE } from '@/utils/strings';

const { base: sp } = spacingTokens;

interface PickupState {
  orderId: string | null;
  code: string;
  pickupError: InlinePickupError | null;
  pickupConfirmed: boolean;
}

const SURFACE = '#FFFFFF';
const OVERLAY = 'rgba(0, 0, 0, 0.65)';
const SHADOW = '#000';
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_MUTED = colorTokens.base.neutral[700];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const TEXT_TERTIARY = colorTokens.light.onSurfaceVariant;
const BORDER = colorTokens.base.neutral[200];
const SURFACE_MUTED = colorTokens.base.neutral[100];
const SURFACE_SUBTLE = colorTokens.base.neutral[50];
const INPUT_SURFACE = colorTokens.base.neutral[50];
const PRIMARY = colorTokens.base.primary[500];
const SUCCESS = colorTokens.base.success[500];
const SUCCESS_SURFACE = '#F0FDF4';
const SUCCESS_BORDER = '#D1FAE5';
const SUCCESS_TEXT = colorTokens.base.success[600];
const ERROR = colorTokens.base.error[500];
const ERROR_SURFACE = '#FEF2F2';
const ERROR_BORDER = '#FECACA';
const ERROR_TEXT = '#991B1B';
const WHITE = '#FFFFFF';

const createPickupState = (orderId: string | null): PickupState => ({
  orderId,
  code: '',
  pickupError: null,
  pickupConfirmed: false,
});

interface OrderSuccessModalProps {
  visible: boolean;
  /** When true, shows an inline loading state inside the modal frame */
  loading?: boolean;
  order: Order | null;
  onDismiss: () => void;
}

export const OrderSuccessModal: React.FC<OrderSuccessModalProps> = ({
  visible,
  loading = false,
  order,
  onDismiss,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const activeOrderId = order?._id ?? null;
  const [pickupState, setPickupState] = useState<PickupState>(() =>
    createPickupState(activeOrderId),
  );
  const currentPickupState =
    pickupState.orderId === activeOrderId ? pickupState : createPickupState(activeOrderId);
  const { code, pickupError, pickupConfirmed } = currentPickupState;
  const pickupCodeAccentStyle = { color: theme.colors.primary };
  const updatePickupState = useCallback(
    (updater: (state: PickupState) => PickupState) => {
      setPickupState(prev => {
        const base = prev.orderId === activeOrderId ? prev : createPickupState(activeOrderId);
        return updater(base);
      });
    },
    [activeOrderId],
  );

  // The order screen's rule: an order handed over, closed, out with the driver
  // or waiting for its payment is not expired by the clock.
  const orderIsExpired = order != null && isOrderExpired(order);

  const confirmMutation = useMutation({
    mutationFn: (pickupCode: string) => ordersService.confirmPickup(order!._id, { pickupCode }),
    onSuccess: () => {
      haptic('success');
      updatePickupState(state => ({
        ...state,
        pickupConfirmed: true,
        code: '',
        pickupError: null,
      }));
      // The factory, not a literal: the key OrderDetails reads is defined once.
      if (activeOrderId !== null) {
        void queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(activeOrderId) });
      }
    },
    onError: error => {
      const nextError = isPickupError(error) ? error.code : 'INVALID_CODE';
      updatePickupState(state => ({
        ...state,
        pickupError: nextError,
      }));
    },
  });

  const handleConfirmPickup = useCallback(() => {
    updatePickupState(state => ({
      ...state,
      pickupError: null,
    }));
    confirmMutation.mutate(code);
  }, [code, confirmMutation, updatePickupState]);

  const handleCodeChange = useCallback(
    (text: string) => {
      updatePickupState(state => ({
        ...state,
        // ASCII digits only: an Arabic keyboard's digits count as the same code.
        code: toHandoverCodeInput(text),
        pickupError: null,
      }));
    },
    [updatePickupState],
  );

  // Never on a delivery order: the driver hands it over (orderStatus).
  const offersPickupCode = order != null && canConfirmPickup(order.status, order.deliveryMode);
  // A delivery order instead shows the code the customer gives the driver.
  const deliveryCode = order != null ? visibleDeliveryCode(order) : null;
  // Four digits, or six for an order placed before the change.
  const canSubmitCode = isCompleteHandoverCode(code) && !confirmMutation.isPending;

  const showLoading = loading || !order;
  const currency = order?.pricing?.currency ?? 'TND';

  return (
    <Modal
      visible={visible}
      transparent
      animationType='fade'
      statusBarTranslucent
      onRequestClose={showLoading ? undefined : onDismiss}
    >
      <View style={styles.backdrop}>
        <View style={styles.modalContainer}>
          <View style={styles.card}>
            {showLoading ? (
              /* ── Placing the order: same card frame, the message at once and the
                  receipt's rows as a skeleton past 300 ms. Never shown as placed
                  before the server says so (DESIGN.md §15.3: never optimistic). ── */
              <View style={styles.loadingContent}>
                <Text variant='body.medium' style={styles.loadingText}>
                  {t('checkout.placingOrder')}
                </Text>
                <SkeletonRows
                  rows={3}
                  rowStyle={styles.loadingRow}
                  label={t('checkout.placingOrder')}
                  testID='order-success-skeleton'
                />
              </View>
            ) : (
              /* ── Order content: morphs in once data arrives ── */
              <>
                {/* Scrolls only when it outgrows the screen (a long order, the
                    notification card, a large font): the footer CTA stays put. */}
                <ScrollView
                  style={styles.scroll}
                  contentContainerStyle={styles.content}
                  bounces={false}
                  keyboardShouldPersistTaps='handled'
                  showsVerticalScrollIndicator={false}
                >
                  {/* Order Number */}
                  <View style={styles.orderNumberRow}>
                    <Icon name='receipt-outline' family='Ionicons' size={18} color={PRIMARY} />
                    <Text variant='label.large' style={styles.orderNumberLabel}>
                      {t('orders.order')}
                    </Text>
                    <Text variant='number' style={styles.orderNumberText}>
                      {order.orderNumber}
                    </Text>
                  </View>

                  <View style={styles.divider} />

                  {/* Items Summary */}
                  <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                      <Icon name='bag-check' family='Ionicons' size={18} color={PRIMARY} />
                      <Text variant='cardTitle' style={styles.sectionTitle}>
                        {t('checkout.orderSummary')}
                      </Text>
                    </View>

                    {(order.items ?? []).map((item, index) => (
                      <View key={index} style={styles.itemRow}>
                        <View style={styles.itemLeft}>
                          <Text variant='number' style={styles.itemQuantity}>
                            {item.quantity}x
                          </Text>
                          <Text variant='body.medium' style={styles.itemName} numberOfLines={1}>
                            {item.offerTitle}
                          </Text>
                        </View>
                        <Text variant='number' style={styles.itemPrice}>
                          {(item.totalPrice ?? 0).toFixed(2)} {currency}
                        </Text>
                      </View>
                    ))}

                    <View style={styles.totalRow}>
                      <Text variant='cardTitle' style={styles.totalLabel}>
                        {t('common.total')}
                      </Text>
                      <Text variant='price' style={styles.totalValue}>
                        {(order.pricing?.total ?? 0).toFixed(2)} {currency}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.divider} />

                  {/* Pickup Info */}
                  <View style={styles.section}>
                    <View style={styles.pickupInfo}>
                      <View style={styles.pickupRow}>
                        <Icon
                          name='calendar'
                          family='Ionicons'
                          size={16}
                          color={colorTokens.base.neutral[700]}
                        />
                        <Text variant='body.small' style={styles.pickupText}>
                          {order.pickupDetails?.scheduledDate
                            ? new Date(order.pickupDetails.scheduledDate).toLocaleDateString(
                                'en-US',
                                {
                                  weekday: 'short',
                                  month: 'short',
                                  day: 'numeric',
                                },
                              )
                            : MISSING_VALUE}
                        </Text>
                      </View>
                      <View style={styles.pickupRow}>
                        <Icon
                          name='time'
                          family='Ionicons'
                          size={16}
                          color={colorTokens.base.neutral[700]}
                        />
                        <Text variant='body.small' style={styles.pickupText}>
                          {order.pickupDetails?.timeSlot?.startTime ?? MISSING_VALUE} -{' '}
                          {order.pickupDetails?.timeSlot?.endTime ?? MISSING_VALUE}
                        </Text>
                      </View>
                      <View style={styles.pickupRow}>
                        <Icon
                          name='location'
                          family='Ionicons'
                          size={16}
                          color={colorTokens.base.neutral[700]}
                        />
                        <Text variant='body.small' style={styles.pickupText} numberOfLines={1}>
                          {getEstablishmentName(order)}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View style={styles.divider} />

                  {/* Confirm Pickup */}
                  {pickupConfirmed ? (
                    <View style={styles.pickupSuccessRow}>
                      <Icon name='checkmark-circle' family='Ionicons' size={24} color={SUCCESS} />
                      <Text variant='body.medium' weight='bold' style={styles.pickupSuccessText}>
                        {t('orders.pickupConfirmed')}
                      </Text>
                    </View>
                  ) : orderIsExpired ? (
                    <View style={styles.expiredRow}>
                      <Icon
                        name='timer-outline'
                        family='Ionicons'
                        size={24}
                        color={colorTokens.base.error[500]}
                      />
                      <View style={styles.expiredTextContainer}>
                        <Text variant='body.medium' weight='bold' style={styles.expiredTitle}>
                          {t('orders.orderExpired')}
                        </Text>
                        <Text variant='body.small' style={styles.expiredSubtitle}>
                          {t(
                            order.deliveryMode === 'delivery'
                              ? 'orders.orderExpiredDeliveryMessage'
                              : 'orders.pickupWindowEnded',
                          )}
                        </Text>
                      </View>
                    </View>
                  ) : offersPickupCode ? (
                    <View style={styles.section}>
                      <Text variant='body.small' style={styles.pickupCodeHint}>
                        <Trans
                          i18nKey='orders.pickupCodeHintModal'
                          components={{
                            accent: (
                              <Text
                                variant='body.small'
                                weight='bold'
                                style={pickupCodeAccentStyle}
                              />
                            ),
                          }}
                        />
                      </Text>

                      <TextInput
                        style={[styles.codeInput, pickupError && styles.codeInputError]}
                        value={code}
                        onChangeText={handleCodeChange}
                        keyboardType='numeric'
                        placeholder={t('orders.codePlaceholderDashes')}
                        placeholderTextColor={TEXT_TERTIARY}
                        autoFocus={false}
                        editable={!confirmMutation.isPending}
                        textAlign='center'
                        accessibilityLabel={t('orders.confirmPickupButton')}
                        accessibilityHint={t('orders.confirmPickupHint')}
                      />

                      {pickupError ? (
                        <View style={styles.inlineError}>
                          <Icon
                            name='alert-circle'
                            family='Ionicons'
                            size={14}
                            color={colorTokens.base.error[500]}
                          />
                          <Text variant='body.small' style={styles.inlineErrorText}>
                            {t(getPickupErrorKey(pickupError))}
                          </Text>
                        </View>
                      ) : (
                        <Text variant='body.small' style={styles.codeInputFootnote}>
                          {t('orders.enterLater')}
                        </Text>
                      )}

                      <Pressable
                        accessibilityRole='button'
                        onPress={handleConfirmPickup}
                        disabled={!canSubmitCode}
                        style={[
                          styles.confirmPickupButton,
                          !canSubmitCode && styles.confirmPickupButtonDisabled,
                        ]}
                      >
                        <Text variant='button' style={styles.confirmPickupButtonText}>
                          {confirmMutation.isPending
                            ? t('orders.confirming')
                            : t('orders.confirmPickupButton')}
                        </Text>
                      </Pressable>
                    </View>
                  ) : deliveryCode !== null ? (
                    <View style={styles.section}>
                      <DeliveryCodeFigure code={deliveryCode} />
                    </View>
                  ) : null}

                  {/* Notification permission, asked only from this tap (pickup and delivery alike) */}
                  <NotificationAccessCard
                    testID='order-notification-access'
                    title={t('notificationAccess.order.title')}
                    body={t('notificationAccess.order.body')}
                    style={styles.notificationAccess}
                  />
                </ScrollView>

                {/* Footer CTA */}
                <View style={styles.footer}>
                  <Pressable
                    accessibilityRole='button'
                    onPress={onDismiss}
                    style={styles.ctaButtonWrapper}
                  >
                    <LinearGradient
                      colors={[PRIMARY, colorTokens.base.primary[400]]}
                      start={readingGradient(0, 0).start}
                      end={readingGradient(0, 0).end}
                      style={styles.ctaButton}
                    >
                      <Text variant='button' style={styles.ctaButtonText}>
                        {pickupConfirmed ? t('common.close') : t('orders.viewMyOrder')}
                      </Text>
                    </LinearGradient>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: OVERLAY,
    justifyContent: 'center',
    alignItems: 'center',
    padding: sp[5],
  },
  modalContainer: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '100%',
  },
  card: {
    maxHeight: '100%',
    backgroundColor: SURFACE,
    borderRadius: 24,
    ...Platform.select({
      ios: {
        overflow: 'hidden' as const,
        shadowColor: SHADOW,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.25,
        shadowRadius: 24,
      },
      android: {
        elevation: 12,
      },
    }),
  },

  // Loading state
  loadingContent: {
    padding: 40,
  },
  loadingText: {
    marginBottom: 16,
    color: TEXT_MUTED,
    textAlign: 'center' as const,
  },
  loadingRow: {
    marginBottom: 16,
  },

  // Content: shrinks and scrolls rather than push the footer off screen
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  content: {
    padding: sp[5],
  },
  notificationAccess: {
    marginTop: sp[3],
  },

  // Order Number — compact inline row
  orderNumberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  orderNumberLabel: {
    color: TEXT_SECONDARY,
  },
  orderNumberText: {
    color: PRIMARY,
  },

  // Section
  section: {
    marginBottom: 4,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  sectionTitle: {
    color: TEXT_PRIMARY,
    marginStart: 8,
  },

  // Items
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  itemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginEnd: sp[3],
  },
  itemQuantity: {
    color: PRIMARY,
    marginEnd: 8,
    minWidth: 24,
  },
  itemName: {
    color: TEXT_MUTED,
    flex: 1,
  },
  itemPrice: {
    color: TEXT_PRIMARY,
  },

  // Total
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 10,
    marginTop: 6,
    borderTopWidth: 1.5,
    borderTopColor: BORDER,
  },
  totalLabel: {
    color: TEXT_PRIMARY,
  },
  totalValue: {
    color: PRIMARY,
  },

  // Pickup Info
  pickupInfo: {
    backgroundColor: SURFACE_SUBTLE,
    borderRadius: 12,
    padding: sp[3],
    gap: 8,
    borderWidth: 1,
    borderColor: BORDER,
  },
  pickupRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  pickupText: {
    color: TEXT_MUTED,
    marginStart: 8,
    flex: 1,
  },

  // Confirm Pickup
  pickupCodeHint: {
    color: TEXT_SECONDARY,
    marginBottom: 10,
  },
  // A TextInput, so the role is spread here rather than taken through the atom.
  codeInput: {
    ...typographyTokens.styles.role.stat,
    ...TEXT_INPUT_RESET,
    // min, not fixed: the figure grows with the phone's font size.
    minHeight: 48,
    borderWidth: 1.5,
    borderColor: BORDER,
    borderRadius: 12,
    letterSpacing: 8,
    backgroundColor: INPUT_SURFACE,
    color: TEXT_PRIMARY,
  },
  codeInputError: {
    borderColor: ERROR,
  },
  codeInputFootnote: {
    color: TEXT_TERTIARY,
    marginTop: 6,
    textAlign: 'center',
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    paddingHorizontal: 4,
  },
  inlineErrorText: {
    color: ERROR,
  },
  confirmPickupButton: {
    marginTop: sp[3],
    backgroundColor: PRIMARY,
    borderRadius: 12,
    paddingVertical: sp[3],
    alignItems: 'center',
  },
  confirmPickupButtonDisabled: {
    opacity: 0.5,
  },
  confirmPickupButtonText: {
    color: WHITE,
  },
  pickupSuccessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: SUCCESS_SURFACE,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: SUCCESS_BORDER,
  },
  pickupSuccessText: {
    color: SUCCESS_TEXT,
  },
  expiredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: ERROR_SURFACE,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: ERROR_BORDER,
  },
  expiredTextContainer: {
    flex: 1,
    gap: 2,
  },
  expiredTitle: {
    color: ERROR,
  },
  expiredSubtitle: {
    color: ERROR_TEXT,
  },

  // Divider
  divider: {
    height: 1,
    backgroundColor: BORDER,
    marginVertical: sp[3],
  },

  // Footer
  footer: {
    padding: 16,
    paddingTop: sp[3],
    borderTopWidth: 1,
    borderTopColor: SURFACE_MUTED,
  },
  ctaButtonWrapper: {
    borderRadius: 16,
  },
  ctaButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: 16,
    ...Platform.select({
      ios: {
        shadowColor: PRIMARY,
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.3,
        shadowRadius: 8,
      },
      android: {
        elevation: 6,
      },
    }),
  },
  ctaButtonText: {
    color: WHITE,
  },
});
