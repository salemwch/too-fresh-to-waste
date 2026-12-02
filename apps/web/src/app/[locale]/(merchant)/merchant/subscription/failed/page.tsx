'use client';

import { useTranslations } from 'next-intl';
import { CircleX } from 'lucide-react';
import { useRouter } from '@/i18n/routing';

export default function SubscriptionFailedPage() {
  const t = useTranslations('subscription.result');
  const router = useRouter();

  return (
    <div className='flex min-h-[60vh] flex-col items-center justify-center gap-lg text-center'>
      <CircleX className='size-16 text-destructive' />
      <h1 className='text-2xl font-bold'>{t('failedTitle')}</h1>
      <p className='max-w-md text-muted-foreground'>{t('failedBody')}</p>
      <button
        onClick={() => router.push('/merchant/dashboard')}
        className='mt-lg rounded-md bg-primary px-2xl py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90'
      >
        {t('goToDashboard')}
      </button>
    </div>
  );
}
