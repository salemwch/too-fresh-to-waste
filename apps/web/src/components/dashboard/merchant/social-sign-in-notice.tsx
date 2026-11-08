'use client';

import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';
import { SOCIAL_PROVIDER_NAMES, type SocialProvider } from '@/lib/sign-in-provider';

/**
 * Shown where a password form would be, for an account that signs in with a
 * social provider: it has no password, and the server refuses to change one.
 */
export function SocialSignInNotice({ provider }: { provider: SocialProvider }) {
  const t = useTranslations('dashboard.signInMethod');

  return (
    <div className='flex items-center gap-md rounded-xl bg-muted/50 p-lg'>
      <CircleAlert className='size-5 text-muted-foreground shrink-0' aria-hidden='true' />
      <p className='text-sm text-muted-foreground'>
        {t('noPassword', { provider: SOCIAL_PROVIDER_NAMES[provider] })}
      </p>
    </div>
  );
}
