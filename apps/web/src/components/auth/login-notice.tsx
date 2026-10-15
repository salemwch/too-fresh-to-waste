'use client';

import { CircleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

/**
 * Why someone arrived at the login page without asking to:
 * - `expired`: their session could not be refreshed (AuthGuard sends them).
 * - `suspended`: their account was disabled (AuthGuard sends them).
 * - `signed-out`: they signed out in another tab (AuthGuard sends them).
 * - `verified`: their email was verified, but the session the link should
 *   have opened could not be read (the email-verified page sends them).
 */
const LOGIN_NOTICES = ['expired', 'suspended', 'signed-out', 'verified'] as const;

export type LoginNoticeReason = (typeof LOGIN_NOTICES)[number];

/** The message key for each reason (JSON keys stay camelCase). */
const MESSAGE_KEY: Record<LoginNoticeReason, string> = {
  expired: 'expired',
  suspended: 'suspended',
  'signed-out': 'signedOut',
  verified: 'verified',
};

/**
 * The `reason` query value, if it is one of ours. Read against this fixed
 * list, so a URL can choose which of our sentences shows but never supply one.
 */
export function readLoginNotice(value: string | null): LoginNoticeReason | null {
  return LOGIN_NOTICES.find(reason => reason === value) ?? null;
}

export function LoginNotice({ reason }: { reason: LoginNoticeReason }) {
  const t = useTranslations('auth');

  return (
    <div
      role='status'
      className='flex items-center gap-sm rounded-lg border border-border bg-muted px-md py-2.5 text-sm text-foreground'
    >
      <CircleAlert className='h-4 w-4 shrink-0' aria-hidden='true' />
      <span>{t(`loginNotice.${MESSAGE_KEY[reason]}`)}</span>
    </div>
  );
}
