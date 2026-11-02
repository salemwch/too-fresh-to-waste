'use client';

import { useTranslations } from 'next-intl';
import { ENGINE_SEND_REASONS, type EngineSendReason } from '@foodwaste/shared';

const isSendReason = (value: string): value is EngineSendReason =>
  (ENGINE_SEND_REASONS as readonly string[]).includes(value);

/**
 * Why a push did not go, in words: every reason in the shared list has a label
 * in en / fr / ar (`__tests__/i18n/engine-admin-keys.test.ts`); anything else reads as `other`.
 */
export function useReasonLabel() {
  const t = useTranslations('adminNotifications.engine.reasons');
  return (reason: string | null): string =>
    reason !== null && isSendReason(reason) ? t(reason) : t('other');
}

export function EngineReasonLabel({ reason }: { reason: string | null }) {
  const label = useReasonLabel();
  return <span>{label(reason)}</span>;
}
