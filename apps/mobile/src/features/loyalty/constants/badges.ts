/**
 * Badge Metadata
 * Visual config for all 12 badge types.
 *
 * Source: BadgeType enum in backend loyalty-account.schema.ts
 */

import { BadgeType } from '../types/loyalty.types';
import { colorTokens } from '@/design-system/tokens/colors';

export interface BadgeMetadata {
  type: BadgeType;
  /** i18n key of the badge name; translate where it is rendered. */
  titleKey: string;
  /** i18n key of what earns the badge; translate where it is rendered. */
  descriptionKey: string;
  icon: string;
  iconFamily: 'Ionicons';
  color: string;
  bgColor: string;
}

export const BADGE_METADATA: Record<BadgeType, BadgeMetadata> = {
  [BadgeType.NEWCOMER]: {
    type: BadgeType.NEWCOMER,
    titleKey: 'loyalty.badges.newcomer.title',
    descriptionKey: 'loyalty.badges.newcomer.description',
    icon: 'star-outline',
    iconFamily: 'Ionicons',
    color: colorTokens.base.warning[500],
    bgColor: '#FEF3C7',
  },
  [BadgeType.ECO_WARRIOR]: {
    type: BadgeType.ECO_WARRIOR,
    titleKey: 'loyalty.badges.ecoWarrior.title',
    descriptionKey: 'loyalty.badges.ecoWarrior.description',
    icon: 'leaf-outline',
    iconFamily: 'Ionicons',
    color: colorTokens.base.success[500],
    bgColor: '#D1FAE5',
  },
  [BadgeType.FREQUENT_SAVER]: {
    type: BadgeType.FREQUENT_SAVER,
    titleKey: 'loyalty.badges.frequentSaver.title',
    descriptionKey: 'loyalty.badges.frequentSaver.description',
    icon: 'bag-handle-outline',
    iconFamily: 'Ionicons',
    color: '#3B82F6',
    bgColor: '#DBEAFE',
  },
  [BadgeType.EARLY_BIRD]: {
    type: BadgeType.EARLY_BIRD,
    titleKey: 'loyalty.badges.earlyBird.title',
    descriptionKey: 'loyalty.badges.earlyBird.description',
    icon: 'sunny-outline',
    iconFamily: 'Ionicons',
    color: '#F97316',
    bgColor: '#FED7AA',
  },
  [BadgeType.NIGHT_OWL]: {
    type: BadgeType.NIGHT_OWL,
    titleKey: 'loyalty.badges.nightOwl.title',
    descriptionKey: 'loyalty.badges.nightOwl.description',
    icon: 'moon-outline',
    iconFamily: 'Ionicons',
    color: '#6366F1',
    bgColor: '#E0E7FF',
  },
  [BadgeType.LOYAL_CUSTOMER]: {
    type: BadgeType.LOYAL_CUSTOMER,
    titleKey: 'loyalty.badges.loyalCustomer.title',
    descriptionKey: 'loyalty.badges.loyalCustomer.description',
    icon: 'heart-outline',
    iconFamily: 'Ionicons',
    color: '#EC4899',
    bgColor: '#FCE7F3',
  },
  [BadgeType.SUPER_SAVER]: {
    type: BadgeType.SUPER_SAVER,
    titleKey: 'loyalty.badges.superSaver.title',
    descriptionKey: 'loyalty.badges.superSaver.description',
    icon: 'cash-outline',
    iconFamily: 'Ionicons',
    color: '#14B8A6',
    bgColor: '#CCFBF1',
  },
  [BadgeType.COMMUNITY_CHAMPION]: {
    type: BadgeType.COMMUNITY_CHAMPION,
    titleKey: 'loyalty.badges.communityChampion.title',
    descriptionKey: 'loyalty.badges.communityChampion.description',
    icon: 'people-outline',
    iconFamily: 'Ionicons',
    color: '#8B5CF6',
    bgColor: '#EDE9FE',
  },
  [BadgeType.STREAK_MASTER]: {
    type: BadgeType.STREAK_MASTER,
    titleKey: 'loyalty.badges.streakMaster.title',
    descriptionKey: 'loyalty.badges.streakMaster.description',
    icon: 'flame-outline',
    iconFamily: 'Ionicons',
    color: colorTokens.base.error[500],
    bgColor: '#FEE2E2',
  },
  [BadgeType.REFERRAL_CHAMPION]: {
    type: BadgeType.REFERRAL_CHAMPION,
    titleKey: 'loyalty.badges.referralChampion.title',
    descriptionKey: 'loyalty.badges.referralChampion.description',
    icon: 'gift-outline',
    iconFamily: 'Ionicons',
    color: colorTokens.base.warning[500],
    bgColor: '#FEF3C7',
  },
  [BadgeType.BUSINESS_RECRUITER]: {
    type: BadgeType.BUSINESS_RECRUITER,
    titleKey: 'loyalty.badges.businessRecruiter.title',
    descriptionKey: 'loyalty.badges.businessRecruiter.description',
    icon: 'business-outline',
    iconFamily: 'Ionicons',
    color: '#0EA5E9',
    bgColor: '#E0F2FE',
  },
  [BadgeType.REVIEWER]: {
    type: BadgeType.REVIEWER,
    titleKey: 'loyalty.badges.reviewer.title',
    descriptionKey: 'loyalty.badges.reviewer.description',
    icon: 'chatbubble-ellipses-outline',
    iconFamily: 'Ionicons',
    color: colorTokens.base.neutral[700],
    bgColor: colorTokens.base.neutral[100],
  },
};

/** Ordered list of all badge types for UI iteration */
export const ALL_BADGE_TYPES: BadgeType[] = Object.values(BadgeType);

/**
 * Badge type -> its title key, as a Map so only own entries match: a wire
 * value such as 'toString' must not reach an Object.prototype member.
 */
const TITLE_KEY_BY_TYPE: ReadonlyMap<string, string> = new Map(
  Object.values(BADGE_METADATA).map(meta => [meta.type, meta.titleKey]),
);

/**
 * The i18n title key for a badge type that came off the wire, or null when the
 * type is absent or unknown (a badge added server-side first). Callers fall
 * back to the server's own name in that case.
 */
export function getBadgeTitleKey(type: string | null | undefined): string | null {
  if (type == null) return null;
  return TITLE_KEY_BY_TYPE.get(type) ?? null;
}
