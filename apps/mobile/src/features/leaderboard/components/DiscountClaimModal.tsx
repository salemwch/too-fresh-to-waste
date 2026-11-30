/**
 * DiscountClaimModal — Bottom-sheet for rank 6+ users to select a partner
 * establishment and claim the season's discount prize (its percent is the
 * season's `discountPercent`, 10 unless the admin set another).
 *
 * UX states:
 *  1. Loading — skeleton placeholder cards while establishments load
 *  2. Selecting — search + paginated list with selection highlight
 *  3. Claiming — button disabled with ActivityIndicator
 *  4. Claimed (hasClaimed=true) — voucher card with code + establishment name
 *  5. Error — red banner above the CTA button
 *  6. Empty — no partner businesses available
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  StyleSheet,
  Modal,
  Pressable,
  ScrollView,
  ActivityIndicator,
  TextInput,
  type TextInputInstance,
} from 'react-native';
import FastImage from 'react-native-fast-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { Icon, Text } from '@/design-system/components/atoms';
import { SkeletonReveal } from '@/design-system/components/atoms/ShimmerBlock';
import {
  CATEGORY_BY_TYPE,
  ESTABLISHMENT_CATEGORIES,
  type EstablishmentCategoryId,
} from '@/features/offers/constants/establishmentCategories';
import { colorTokens, withAlpha } from '@/design-system/tokens/colors';
import { Freshness } from '@/lib/react-query/freshness';
import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { getOptimizedImageUrl, IMAGE_PRESETS } from '@/utils/imageTransform';
import { seasonDayRange } from '@/features/voting/utils/seasonDay';

import {
  resolveSeasonDiscountPercent,
  type GrandPrizeMiss,
  type PrizeClaimResponse,
} from '@foodwaste/shared';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

import { bagMeterFill } from '../utils/seasonLock';

const { base: sp, radius } = spacingTokens;

// ─── Color constants (mirrors LeaderboardScreen / WinnerCelebrationModal) ────
const PRIMARY = colorTokens.base.primary[500];
const GOLD_TEXT = '#B45309';
const SURFACE = '#FFFFFF';
const BORDER = colorTokens.base.neutral[200];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const TEXT_TERTIARY = colorTokens.light.onSurfaceVariant;
const OVERLAY = 'rgba(0,0,0,0.45)';
const INVERSE_TEXT = '#FFFFFF';
const ERROR = '#DC2626';
const AMBER_BG = '#FEF3C7';
const AMBER_TEXT = '#92400E';
const SUCCESS_BG = '#F0FDF4';
const SUCCESS_TEXT = '#166534';
const DELIVERED_BG = '#EFF6FF';
const DELIVERED_TEXT = '#1E40AF';

const PAGE_SIZE = 5;

// ─── Establishment type -> translated category label ─────────────────────────
// `est.type` is a raw EstablishmentType ('fast_food'); the reader sees the
// category label instead. Maps, not object lookups, so a wire value such as
// 'toString' cannot reach an Object.prototype member.
const OTHER_CATEGORY_LABEL_KEY = 'establishmentCategories.other';
const CATEGORY_ID_BY_TYPE: ReadonlyMap<string, EstablishmentCategoryId> = new Map(
  Object.entries(CATEGORY_BY_TYPE),
);
const LABEL_KEY_BY_CATEGORY: ReadonlyMap<EstablishmentCategoryId, string> = new Map(
  ESTABLISHMENT_CATEGORIES.map(category => [category.id, category.labelKey]),
);

/** The category label key for a type off the wire; an unknown type reads as "Other". */
function categoryLabelKey(type: string): string {
  const categoryId = CATEGORY_ID_BY_TYPE.get(type);
  if (categoryId === undefined) return OTHER_CATEGORY_LABEL_KEY;
  return LABEL_KEY_BY_CATEGORY.get(categoryId) ?? OTHER_CATEGORY_LABEL_KEY;
}

// ─── Local type for establishment list items ────────────────────────────────
interface EstablishmentItem {
  _id: string;
  name: string;
  type: string;
  images: string[];
  address?: {
    city?: string;
  };
}

interface EstablishmentPage {
  establishments: EstablishmentItem[];
  total: number;
}

/** One key per (search, how many rows): "Show more" reads the next one from cache. */
const establishmentsKey = (search: string, limit: number) =>
  ['establishments', 'active', search, limit] as const;

async function fetchEstablishments(
  search: string,
  limit: number,
  signal?: AbortSignal,
): Promise<EstablishmentPage> {
  const params = {
    status: 'active' as const,
    page: 1,
    limit,
    ...(search.trim().length > 0 ? { search: search.trim() } : {}),
  };
  const response = await apiClient.get<BackendApiResponse<EstablishmentItem[]>>('/establishments', {
    params,
    ...(signal !== undefined && { signal }),
  });
  const establishments = unwrapBackendResponse(response, 'establishments') as EstablishmentItem[];
  const total = (response.data?.meta?.total as number) ?? establishments.length;
  return { establishments, total };
}

// ─── Props ──────────────────────────────────────────────────────────────────
interface DiscountClaimModalProps {
  visible: boolean;
  onClose: () => void;
  rank: number;
  hasClaimed: boolean;
  claimData: PrizeClaimResponse | null;
  onClaim: (establishmentId: string) => void;
  isClaiming: boolean;
  error: string | null;
  firstName: string;
  /**
   * The season's discount in percent, from the claim status. Optional: an API
   * older than the field omits it, and the modal then says 10. A claimed
   * voucher shows its own percent (`claimData.discountPercent`) first.
   */
  discountPercent?: number | undefined;
  /**
   * Why this is the discount and not the grand prize: set only when the
   * player's rank would have won it and the bags alone kept them out (claim
   * status `grandPrizeMiss`). Null or absent shows nothing.
   */
  grandPrizeMiss?: GrandPrizeMiss | null | undefined;
}

// ─── Debounce hook ──────────────────────────────────────────────────────────
function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

// ─── Component ──────────────────────────────────────────────────────────────
export const DiscountClaimModal: React.FC<DiscountClaimModalProps> = ({
  visible,
  onClose,
  rank,
  hasClaimed,
  claimData,
  onClaim,
  isClaiming,
  error,
  firstName,
  discountPercent,
  grandPrizeMiss,
}) => {
  const { t, i18n } = useTranslation();
  // The block needs every number it states: a miss the server sent with dates
  // that do not parse, or no bag missing, says nothing rather than half.
  const miss = useMemo(() => {
    // The screen passes rank 0 until the claim status answers.
    if (!grandPrizeMiss || rank <= 0) return null;
    const short = grandPrizeMiss.minimumBags - grandPrizeMiss.bagsSaved;
    // Tunis days: `seasonEndsAt` is the next half-year's first midnight, excluded.
    const days = seasonDayRange(
      grandPrizeMiss.seasonStartsAt,
      grandPrizeMiss.seasonEndsAt,
      i18n.language,
    );
    if (short <= 0 || days === null) {
      return null;
    }
    return {
      ...grandPrizeMiss,
      short,
      start: days.start,
      end: days.end,
      filled:
        `${bagMeterFill(grandPrizeMiss.bagsSaved, grandPrizeMiss.minimumBags) * 100}%` as const,
    };
  }, [grandPrizeMiss, rank, i18n.language]);
  const seasonPercent = resolveSeasonDiscountPercent(discountPercent);
  // The voucher is worth what it was claimed at, even if the season changed.
  const voucherPercent = resolveSeasonDiscountPercent(claimData?.discountPercent, discountPercent);
  const insets = useSafeAreaInsets();
  const sheetBottomPad = Math.max(insets.bottom, 24);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const searchInputRef = useRef<TextInputInstance>(null);

  const debouncedSearch = useDebouncedValue(searchText, 300);

  // Reset visible count when search changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    setSelectedId(null);
  }, [debouncedSearch]);

  // Reset state when modal opens
  useEffect(() => {
    if (visible && !hasClaimed) {
      setSearchText('');
      setVisibleCount(PAGE_SIZE);
      setSelectedId(null);
    }
  }, [visible, hasClaimed]);

  // Fetch active establishments with search + pagination
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: establishmentsKey(debouncedSearch, visibleCount),
    queryFn: ({ signal }) => fetchEstablishments(debouncedSearch, visibleCount, signal),
    enabled: visible && !hasClaimed,
    staleTime: Freshness.SHORT,
    placeholderData: prev => prev,
  });

  const establishments = data?.establishments ?? [];
  const total = data?.total ?? 0;
  const hasMore = visibleCount < total;

  // The next "Show more" is read while this page is on screen, so the tap
  // answers from cache instead of waiting on the network.
  useEffect(() => {
    if (!visible || hasClaimed || data === undefined || !hasMore) return;
    const next = visibleCount + PAGE_SIZE;
    void queryClient.prefetchQuery({
      queryKey: establishmentsKey(debouncedSearch, next),
      queryFn: ({ signal }) => fetchEstablishments(debouncedSearch, next, signal),
      staleTime: Freshness.SHORT,
    });
  }, [visible, hasClaimed, data, hasMore, visibleCount, debouncedSearch, queryClient]);

  // Derive the selected establishment name for the button label
  const selectedName = establishments.find(e => e._id === selectedId)?.name;

  // Status label + colors for claimed voucher
  const statusConfig = useMemo(() => {
    if (claimData?.status === 'verified') {
      return { label: t('leaderboard.statusVerified'), bg: SUCCESS_BG, text: SUCCESS_TEXT };
    }
    if (claimData?.status === 'delivered') {
      return { label: t('leaderboard.statusDelivered'), bg: DELIVERED_BG, text: DELIVERED_TEXT };
    }
    return { label: t('leaderboard.statusPending'), bg: AMBER_BG, text: AMBER_TEXT };
  }, [claimData?.status, t]);

  const handleShowMore = useCallback(() => setVisibleCount(c => c + PAGE_SIZE), []);

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={styles.modalOverlay}
        onPress={onClose}
        accessibilityRole='button'
        accessibilityLabel={t('leaderboard.a11yCloseDiscount')}
        accessibilityHint={t('leaderboard.a11yCloseDiscountHint')}
      >
        <Pressable
          style={[styles.modalSheet, { paddingBottom: sheetBottomPad }]}
          accessibilityRole='none'
          onPress={() => undefined}
        >
          <View style={styles.modalHandle} />

          {/* Title */}
          <Text variant='sectionTitle' style={styles.heading}>
            {hasClaimed ? t('leaderboard.voucherTitle') : t('leaderboard.chooseBusiness')}
          </Text>

          {/* Why this is the discount and not the grand prize */}
          {miss && (
            <View style={styles.missBanner} testID='discount-bags-short'>
              <Text
                variant='body.medium'
                weight='bold'
                style={styles.missTitle}
                accessibilityRole='header'
              >
                {t('leaderboard.grandPrizeMissTitle')}
              </Text>
              <Text variant='body.small' style={styles.missHint}>
                {t('leaderboard.grandPrizeMissBody', {
                  rank,
                  count: miss.minimumBags,
                  start: miss.start,
                  end: miss.end,
                  saved: miss.bagsSaved,
                })}
              </Text>
              <View style={styles.missTrack}>
                <View
                  style={[styles.missFill, { width: miss.filled }]}
                  testID='discount-bags-meter-fill'
                />
              </View>
              <View style={styles.missRow}>
                <Text variant='body.medium' weight='bold' style={styles.missTitle}>
                  {t('leaderboard.grandPrizeMissProgress', {
                    saved: miss.bagsSaved,
                    count: miss.minimumBags,
                  })}
                </Text>
                <Text variant='body.small' style={styles.missHint}>
                  {t('leaderboard.grandPrizeMissShort', { count: miss.short })}
                </Text>
              </View>
              <Text variant='body.small' style={styles.missHint}>
                {t('leaderboard.grandPrizeMissNext', { count: miss.minimumBags })}
              </Text>
            </View>
          )}

          {/* Search bar — only when selecting */}
          {!hasClaimed && (
            <View style={styles.searchContainer}>
              <Icon name='search-outline' family='Ionicons' size={18} color={TEXT_TERTIARY} />
              <TextInput
                ref={searchInputRef}
                style={styles.searchInput}
                placeholder={t('leaderboard.searchBusinesses')}
                accessibilityLabel={t('leaderboard.a11ySearchInput')}
                accessibilityHint={t('leaderboard.a11ySearchInputHint')}
                placeholderTextColor={TEXT_TERTIARY}
                value={searchText}
                onChangeText={setSearchText}
                autoCorrect={false}
                returnKeyType='search'
              />
              {searchText.length > 0 && (
                <Pressable
                  onPress={() => setSearchText('')}
                  hitSlop={8}
                  accessibilityRole='button'
                  accessibilityLabel={t('leaderboard.a11yClearSearch')}
                  accessibilityHint={t('common.a11yCloseModalHint')}
                >
                  <Icon name='close-circle' family='Ionicons' size={18} color={TEXT_TERTIARY} />
                </Pressable>
              )}
            </View>
          )}

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps='handled'
          >
            {hasClaimed ? (
              /* ── Claimed voucher card ── */
              <View style={styles.voucherCard}>
                <View style={styles.voucherIconCircle}>
                  <Icon name='gift-outline' family='Ionicons' size={28} color={PRIMARY} />
                </View>
                <Text variant='stat' style={styles.voucherDiscount}>
                  {t('leaderboard.prizeDiscount', { percent: voucherPercent })}
                </Text>
                <Text variant='cardTitle' style={styles.voucherEstName}>
                  {claimData?.establishmentName ?? t('leaderboard.partnerBusiness')}
                </Text>

                {/* Voucher code */}
                {claimData?.voucherCode != null && (
                  <View style={styles.voucherCodeBox}>
                    <Text variant='label.small' style={styles.voucherCodeLabel}>
                      {t('leaderboard.voucherCode')}
                    </Text>
                    <Text variant='stat' style={styles.voucherCode}>
                      {claimData.voucherCode}
                    </Text>
                  </View>
                )}

                <Text variant='body.medium' style={styles.voucherUser}>
                  {firstName}
                </Text>
                <View style={[styles.statusBadge, { backgroundColor: statusConfig.bg }]}>
                  <Text
                    variant='badge'
                    style={[styles.statusBadgeText, { color: statusConfig.text }]}
                  >
                    {statusConfig.label}
                  </Text>
                </View>
                <Text variant='body.small' style={styles.voucherNote}>
                  {t('leaderboard.voucherNote')}
                </Text>
              </View>
            ) : isLoading ? (
              /* ── Loading skeletons, unseen for their first 300 ms ── */
              <SkeletonReveal testID='discount-claim-skeleton'>
                {[1, 2, 3, 4, 5].map(i => (
                  <View key={i} style={styles.skeletonRow}>
                    <View style={styles.skeletonAvatar} />
                    <View style={styles.skeletonTextGroup}>
                      <View style={styles.skeletonName} />
                      <View style={styles.skeletonSub} />
                    </View>
                  </View>
                ))}
              </SkeletonReveal>
            ) : establishments.length === 0 ? (
              /* ── Empty state ── */
              <View style={styles.emptyState}>
                <Icon name='storefront-outline' family='Ionicons' size={48} color={TEXT_TERTIARY} />
                <Text variant='cardTitle' style={styles.emptyHeading}>
                  {debouncedSearch.length > 0
                    ? t('leaderboard.noResults')
                    : t('leaderboard.noPartners')}
                </Text>
                <Text variant='body.medium' style={styles.emptySubtext}>
                  {debouncedSearch.length > 0
                    ? t('leaderboard.tryDifferentSearch')
                    : t('leaderboard.checkBackLater')}
                </Text>
              </View>
            ) : (
              /* ── Establishment list ── */
              <>
                {/* Result count */}
                <Text variant='body.small' style={styles.resultCount}>
                  {t('leaderboard.businessesFound', { count: total })}
                </Text>

                {establishments.map(est => {
                  const isSelected = selectedId === est._id;
                  const images = est.images ?? [];
                  const imageUri =
                    images.length > 0
                      ? getOptimizedImageUrl(images[0], IMAGE_PRESETS.avatar)
                      : undefined;
                  const initials = est.name.slice(0, 2).toUpperCase();

                  return (
                    <Pressable
                      key={est._id}
                      style={[styles.estRow, isSelected && styles.estRowSelected]}
                      onPress={() => setSelectedId(est._id)}
                      accessibilityRole='button'
                      accessibilityLabel={t('leaderboard.a11ySelectBusiness', { name: est.name })}
                      accessibilityHint={t('common.a11yOpensDetailsHint')}
                      accessibilityState={{ selected: isSelected }}
                    >
                      {/* Avatar */}
                      {imageUri != null ? (
                        <FastImage
                          source={{ uri: imageUri, priority: FastImage.priority.normal }}
                          style={styles.estAvatar}
                        />
                      ) : (
                        <View style={[styles.estAvatar, styles.estAvatarFallback]}>
                          <Text
                            variant='label.large'
                            weight='bold'
                            style={styles.estAvatarInitials}
                          >
                            {initials}
                          </Text>
                        </View>
                      )}

                      {/* Info */}
                      <View style={styles.estInfo}>
                        <Text variant='cardTitle' style={styles.estName} numberOfLines={1}>
                          {est.name}
                        </Text>
                        <View style={styles.estMetaRow}>
                          <View style={styles.typeBadge}>
                            <Text variant='badge' style={styles.typeBadgeText}>
                              {t(categoryLabelKey(est.type))}
                            </Text>
                          </View>
                          {est.address?.city != null && (
                            <Text variant='body.small' style={styles.estCity} numberOfLines={1}>
                              {est.address.city}
                            </Text>
                          )}
                        </View>
                      </View>

                      {/* Check indicator */}
                      {isSelected && (
                        <Icon name='checkmark-circle' family='Ionicons' size={22} color={PRIMARY} />
                      )}
                    </Pressable>
                  );
                })}

                {/* Show more button */}
                {hasMore && (
                  <Pressable
                    style={styles.showMoreBtn}
                    onPress={handleShowMore}
                    accessibilityRole='button'
                    accessibilityLabel={t('leaderboard.a11yShowMoreBusinesses')}
                    accessibilityHint={t('common.a11yAppliesActionHint')}
                  >
                    <Text variant='button' style={styles.showMoreText}>
                      {t('leaderboard.showMore')}
                    </Text>
                    <Icon name='chevron-down-outline' family='Ionicons' size={16} color={PRIMARY} />
                  </Pressable>
                )}
              </>
            )}
          </ScrollView>

          {/* ── Error banner ── */}
          {error != null && !hasClaimed && (
            <View style={styles.errorBanner}>
              <Icon name='alert-circle-outline' family='Ionicons' size={18} color={ERROR} />
              <Text variant='body.small' style={styles.errorText}>
                {error}
              </Text>
            </View>
          )}

          {/* ── Fixed bottom button ── */}
          {hasClaimed ? (
            <Pressable
              style={styles.modalBtn}
              onPress={onClose}
              accessibilityRole='button'
              accessibilityLabel={t('leaderboard.gotIt')}
              accessibilityHint={t('leaderboard.a11yDismissVoucher')}
            >
              <Text variant='button' style={styles.modalBtnTxt}>
                {t('leaderboard.gotIt')}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              style={[
                styles.modalBtn,
                (selectedId == null || isClaiming) && styles.modalBtnDisabled,
              ]}
              onPress={() => {
                if (selectedId != null) {
                  onClaim(selectedId);
                }
              }}
              disabled={selectedId == null || isClaiming}
              accessibilityRole='button'
              accessibilityLabel={
                selectedName != null
                  ? t('leaderboard.claimAt', { name: selectedName, percent: seasonPercent })
                  : t('leaderboard.selectBusinessFirst')
              }
              accessibilityHint={t('leaderboard.a11yClaimDiscountHint', { percent: seasonPercent })}
            >
              {isClaiming ? (
                <ActivityIndicator size='small' color={INVERSE_TEXT} />
              ) : (
                <Text variant='button' style={styles.modalBtnTxt} numberOfLines={1}>
                  {selectedName != null
                    ? t('leaderboard.claimAt', { name: selectedName, percent: seasonPercent })
                    : t('leaderboard.selectBusiness')}
                </Text>
              )}
            </Pressable>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
};

// ─── Styles ─────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  // ── Modal shell ──
  modalOverlay: {
    flex: 1,
    backgroundColor: OVERLAY,
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: SURFACE,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: sp[3],
    maxHeight: '85%',
  },
  modalHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: BORDER,
    alignSelf: 'center',
    marginBottom: 16,
  },
  scrollContent: {
    paddingBottom: 16,
  },

  // ── Heading ──
  heading: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: 16,
  },

  // ── Search bar ──
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: colorTokens.base.neutral[50],
    paddingHorizontal: sp[3],
    marginBottom: sp[3],
    gap: 8,
  },
  searchInput: {
    ...typographyTokens.styles.body.medium,
    flex: 1,
    color: TEXT_PRIMARY,
    paddingVertical: 0,
  },

  // ── Result count ──
  resultCount: {
    color: TEXT_TERTIARY,
    marginBottom: 8,
  },

  // ── Establishment row ──
  estRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 56,
    borderRadius: 14,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: BORDER,
    paddingHorizontal: sp[3],
    marginBottom: 10,
  },
  estRowSelected: {
    borderColor: PRIMARY,
    backgroundColor: `${PRIMARY}08`,
  },
  estAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  estAvatarFallback: {
    backgroundColor: `${PRIMARY}15`,
    alignItems: 'center',
    justifyContent: 'center',
  },
  estAvatarInitials: {
    color: PRIMARY,
  },
  estInfo: {
    flex: 1,
    marginStart: sp[3],
  },
  estName: {
    color: TEXT_PRIMARY,
  },
  estMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 3,
    gap: 8,
  },
  typeBadge: {
    backgroundColor: `${PRIMARY}12`,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  typeBadgeText: {
    color: PRIMARY,
  },
  estCity: {
    color: TEXT_SECONDARY,
  },

  // ── Show more ──
  showMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
    borderRadius: 10,
    backgroundColor: `${PRIMARY}08`,
    gap: 4,
  },
  showMoreText: {
    color: PRIMARY,
  },

  // ── Loading skeletons ──
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 56,
    borderRadius: 14,
    backgroundColor: colorTokens.base.neutral[50],
    paddingHorizontal: sp[3],
    marginBottom: 10,
  },
  skeletonAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colorTokens.base.neutral[200],
  },
  skeletonTextGroup: {
    marginStart: sp[3],
    gap: 6,
  },
  skeletonName: {
    width: 120,
    height: 14,
    borderRadius: 4,
    backgroundColor: colorTokens.base.neutral[200],
  },
  skeletonSub: {
    width: 80,
    height: 10,
    borderRadius: 4,
    backgroundColor: colorTokens.base.neutral[100],
  },

  // ── Empty state ──
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: sp[3],
  },
  emptyHeading: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
  },
  emptySubtext: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    maxWidth: 240,
  },

  // ── Voucher card (claimed state) ──
  voucherCard: {
    alignItems: 'center',
    borderWidth: 2,
    borderColor: BORDER,
    borderStyle: 'dashed',
    borderRadius: 16,
    paddingVertical: 28,
    paddingHorizontal: sp[5],
    marginTop: 8,
  },
  voucherIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: `${PRIMARY}12`,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  voucherDiscount: {
    color: GOLD_TEXT,
    textAlign: 'center',
    marginBottom: 4,
  },
  voucherEstName: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: 16,
  },
  voucherCodeBox: {
    alignItems: 'center',
    backgroundColor: colorTokens.base.neutral[50],
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 12,
    paddingVertical: sp[3],
    paddingHorizontal: 24,
    marginBottom: 16,
  },
  voucherCodeLabel: {
    color: TEXT_TERTIARY,
    marginBottom: 4,
  },
  voucherCode: {
    color: PRIMARY,
    // A code read out character by character: tracked wide (DESIGN.md §3.5).
    letterSpacing: typographyTokens.letterSpacing.widest,
  },
  voucherUser: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: sp[3],
  },
  statusBadge: {
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 6,
    marginBottom: 16,
  },
  statusBadgeText: {},
  voucherNote: {
    color: TEXT_TERTIARY,
    textAlign: 'center',
  },

  // ── Why a discount and not the grand prize ──
  missBanner: {
    backgroundColor: AMBER_BG,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: sp[3],
    gap: sp.xs,
  },
  missTitle: { color: AMBER_TEXT },
  missHint: { color: AMBER_TEXT },
  // Same meter as SeasonLockCard's, in this banner's amber.
  missTrack: {
    height: 8,
    borderRadius: radius.full,
    backgroundColor: withAlpha(AMBER_TEXT, 0.2),
    overflow: 'hidden',
    // The fill grows from the start edge: right to left in Arabic.
    flexDirection: 'row',
  },
  missFill: { height: 8, borderRadius: radius.full, backgroundColor: AMBER_TEXT },
  missRow: { flexDirection: 'row', justifyContent: 'space-between', gap: sp.sm },

  // ── Error banner ──
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: sp[3],
  },
  errorText: {
    flex: 1,
    color: ERROR,
  },

  // ── Button ──
  modalBtn: {
    backgroundColor: PRIMARY,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: sp[5],
    alignItems: 'center',
    marginBottom: 8,
  },
  modalBtnDisabled: {
    opacity: 0.5,
  },
  modalBtnTxt: {
    color: INVERSE_TEXT,
  },
});
