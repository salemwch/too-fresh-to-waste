'use client';

import { useTranslations } from 'next-intl';
import { PasswordChangeSection } from '@/components/dashboard/merchant/password-change-section';
import { TwoStepSection } from '@/components/dashboard/security/two-step-section';

export default function MerchantSecurityPage() {
  const t = useTranslations('dashboard.merchantSecurity');

  return (
    <div className='max-w-md'>
      <div className='mb-xl'>
        <h1 className='font-display text-lg font-semibold text-slate-900'>{t('title')}</h1>
        <p className='text-xs text-slate-500 mt-xxs'>{t('description')}</p>
      </div>
      <PasswordChangeSection />
      <div className='mt-2xl'>
        <TwoStepSection />
      </div>
    </div>
  );
}
