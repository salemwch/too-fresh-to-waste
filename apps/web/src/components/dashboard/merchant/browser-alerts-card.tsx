'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, BellOff, LoaderCircle, RefreshCw, Share, Smartphone } from 'lucide-react';

import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import { useBrowserAlerts } from '@/hooks/use-browser-alerts';
import { useFailureCopy } from '@/lib/use-failure-copy';

const ICON_TILE =
  'h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500 shrink-0';

function CardShell({
  icon,
  title,
  children,
  role,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <section
      aria-labelledby='browser-alerts-title'
      {...(role ? { role } : {})}
      className='glass rounded-2xl shadow-soft p-lg flex items-start gap-sm'
    >
      <div className={ICON_TILE}>{icon}</div>
      <div className='min-w-0 flex-1'>
        <h2 id='browser-alerts-title' className='font-heading text-lg text-primary-500'>
          {title}
        </h2>
        {children}
      </div>
    </section>
  );
}

/**
 * "Allow alerts" on the merchant dashboard: one tap per phone or computer so
 * new orders and the daily Surprise Bag questions reach it as browser
 * notifications (.claude/work/merchant-daily-availability.md, Alerts). Hidden
 * once this device gets them, and when the deployment has no Firebase config.
 */
export function BrowserAlertsCard() {
  const t = useTranslations('dashboard.browserAlerts');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const { status, error, enable } = useBrowserAlerts();

  switch (status) {
    case 'checking':
    case 'hidden':
    case 'on':
      return null;

    case 'registering':
      return (
        <CardShell
          role='status'
          icon={<LoaderCircle size={20} aria-hidden='true' className='animate-spin' />}
          title={t('title')}
        >
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('registering')}</p>
        </CardShell>
      );

    case 'prompt':
      return (
        <CardShell icon={<Bell size={20} aria-hidden='true' />} title={t('title')}>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('promptBody')}</p>
          <Button size='sm' className='mt-md' onClick={enable}>
            <Bell aria-hidden='true' />
            {t('allow')}
          </Button>
        </CardShell>
      );

    case 'install-on-iphone':
      return (
        <CardShell icon={<Smartphone size={20} aria-hidden='true' />} title={t('iphoneTitle')}>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('iphoneBody')}</p>
          <ol className='mt-sm space-y-xs text-xs text-primary-500 list-decimal ps-lg'>
            <li>
              <span className='inline-flex items-center gap-xs'>
                {t('iphoneStepShare')}
                <Share size={14} aria-hidden='true' />
              </span>
            </li>
            <li>{t('iphoneStepAdd')}</li>
            <li>{t('iphoneStepOpen')}</li>
          </ol>
        </CardShell>
      );

    case 'unsupported':
      return (
        <CardShell icon={<BellOff size={20} aria-hidden='true' />} title={t('unsupportedTitle')}>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('unsupportedBody')}</p>
        </CardShell>
      );

    case 'denied':
      return (
        <CardShell icon={<BellOff size={20} aria-hidden='true' />} title={t('deniedTitle')}>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('deniedBody')}</p>
        </CardShell>
      );

    case 'failed': {
      const failure = failureCopy(error, t('failed'));
      return (
        <CardShell role='alert' icon={<BellOff size={20} aria-hidden='true' />} title={t('title')}>
          <p className='text-sm font-medium text-red-700 mt-xxs'>{failure.message}</p>
          <FailureReference reference={failure.reference} className='mt-xs' />
          <Button variant='outline' size='sm' className='mt-md' onClick={enable}>
            <RefreshCw aria-hidden='true' />
            {tCommon('retry')}
          </Button>
        </CardShell>
      );
    }
  }
}
