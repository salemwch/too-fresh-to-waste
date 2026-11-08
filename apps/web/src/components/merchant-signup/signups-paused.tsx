import { CircleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';

/** Replaces the sign-up form while `FEATURE_NEW_SIGNUPS` is off. */
export function SignupsPaused() {
  const t = useTranslations('merchantSignup');
  return (
    <div className='flex flex-col items-center text-center space-y-xl' data-testid='signups-paused'>
      <div className='flex h-20 w-20 items-center justify-center rounded-full bg-muted'>
        <CircleAlert className='h-10 w-10 text-muted-foreground' aria-hidden='true' />
      </div>
      <div className='space-y-sm'>
        <h2
          className='text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          {t('signupsPausedTitle')}
        </h2>
        <p className='text-sm leading-relaxed text-muted-foreground sm:text-base'>
          {t('signupsPausedDescription')}
        </p>
      </div>
      <p className='text-center text-sm text-muted-foreground sm:text-base'>
        {t('hasAccount')}{' '}
        <Link href='/login' className='font-medium text-primary hover:text-primary/80'>
          {t('loginLink')}
        </Link>
      </p>
    </div>
  );
}
