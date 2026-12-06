import { useCallback } from 'react';
import { useTranslations } from 'next-intl';

import type { AdminAction, AuditTargetType } from '@/types/admin';

/**
 * Every admin audit action. A `Record` over `AdminAction`, the generated API
 * type: an action the backend adds fails `type-check` here until it is listed,
 * and `admin-action-label.test.ts` then fails until en, fr and ar label it
 * under `dashboard.adminShared.auditActions`.
 */
const LISTED: Record<AdminAction, true> = {
  user_created: true,
  user_updated: true,
  user_suspended: true,
  user_blocked: true,
  user_activated: true,
  user_deleted: true,
  establishment_approved: true,
  establishment_rejected: true,
  establishment_suspended: true,
  establishment_reactivated: true,
  establishment_updated: true,
  establishment_trial_extended: true,
  establishment_marked_as_paid: true,
  establishment_publishing_stop_lifted: true,
  order_cancelled: true,
  order_refunded: true,
  order_updated: true,
  offer_featured: true,
  offer_unfeatured: true,
  offer_disabled: true,
  offer_enabled: true,
  offer_deleted: true,
  offer_restored: true,
  review_flagged: true,
  review_approved: true,
  review_rejected: true,
  review_deleted: true,
  system_config_updated: true,
  bulk_operation: true,
  data_export: true,
  login: true,
  logout: true,
};

// Safe: the keys of a complete `Record<AdminAction, true>` literal are exactly the actions.
export const ADMIN_ACTIONS = Object.keys(LISTED) as AdminAction[];

export function isAdminAction(value: string): value is AdminAction {
  return Object.prototype.hasOwnProperty.call(LISTED, value);
}

/**
 * The label of an audit action in the page's language. A value the API does
 * not list (a record older than its enum) reads as its words rather than a
 * missing-message path.
 */
export function useAdminActionLabel(): (action: string) => string {
  const t = useTranslations('dashboard.adminShared.auditActions');
  return useCallback(
    (action: string) => (isAdminAction(action) ? t(action) : action.replace(/_/g, ' ')),
    [t],
  );
}

/** Every kind of thing an audit entry is about, over the generated API type (see `LISTED`). */
const TARGET_TYPES_LISTED: Record<AuditTargetType, true> = {
  user: true,
  establishment: true,
  order: true,
  review: true,
  offer: true,
  system: true,
};

// Safe: the keys of a complete `Record<AuditTargetType, true>` literal are exactly the types.
export const AUDIT_TARGET_TYPES = Object.keys(TARGET_TYPES_LISTED) as AuditTargetType[];

function isAuditTargetType(value: string): value is AuditTargetType {
  return Object.prototype.hasOwnProperty.call(TARGET_TYPES_LISTED, value);
}

/** What an audit entry is about (`targetType`), in the page's language. */
export function useAuditTargetTypeLabel(): (targetType: string) => string {
  const t = useTranslations('dashboard.adminShared.targetTypes');
  return useCallback(
    (targetType: string) => (isAuditTargetType(targetType) ? t(targetType) : targetType),
    [t],
  );
}
