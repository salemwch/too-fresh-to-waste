'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@foodwaste/ui';

import { LazyGoogleSignInButton } from '@/components/auth/lazy-google-sign-in-button';

/**
 * How the merchant signs up: with Google (no password, no email to confirm),
 * or with an email and a password as before.
 */
export function SignupIdentityStep({
  onGoogleCredential,
  onUseEmail,
}: {
  onGoogleCredential: (idToken: string) => void;
  onUseEmail: () => void;
}) {
  const t = useTranslations('merchantSignup');
  return (
    <div className='space-y-lg sm:space-y-xl'>
      <div>
        <h2
          className='text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          {t('identityTitle')}
        </h2>
        <p className='mt-xs text-sm text-muted-foreground sm:text-base'>
          {t('identityDescription')}
        </p>
      </div>

      <div className='space-y-md'>
        <LazyGoogleSignInButton onCredential={onGoogleCredential} />
        <Button
          type='button'
          variant='outline'
          className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
          onClick={onUseEmail}
        >
          {t('useEmailInstead')}
        </Button>
      </div>
    </div>
  );
}
