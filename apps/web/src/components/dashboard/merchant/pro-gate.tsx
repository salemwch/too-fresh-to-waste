'use client';

import { useState } from 'react';
import { ChartColumn, CircleAlert, FileText, Lock, Star } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FailureReference } from '@/components/failure-reference';
import { useMyEstablishment } from '@/hooks/use-merchant-dashboard';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { SubscriptionModal } from './subscription-modal';

function PlaceholderSkeleton() {
  return (
    <div className='space-y-2xl pointer-events-none select-none' aria-hidden='true'>
      <div className='flex items-center justify-between'>
        <div>
          <div className='h-3 w-24 rounded bg-muted' />
          <div className='h-8 w-56 rounded bg-muted mt-sm' />
          <div className='h-3 w-72 rounded bg-muted mt-sm' />
        </div>
        <div className='h-10 w-32 rounded-full bg-muted' />
      </div>

      <div className='grid grid-cols-1 md:grid-cols-3 gap-lg'>
        {[ChartColumn, Star, FileText].map((Icon, i) => (
          <div key={i} className='rounded-2xl border border-border bg-card p-2xl space-y-lg'>
            <div className='flex items-center gap-md'>
              <div className='h-10 w-10 rounded-xl bg-muted grid place-items-center'>
                <Icon className='size-5 text-muted-foreground/30' />
              </div>
              <div className='space-y-1.5 flex-1'>
                <div className='h-3 w-20 rounded bg-muted' />
                <div className='h-5 w-16 rounded bg-muted' />
              </div>
            </div>
            <div className='h-2 w-full rounded-full bg-muted' />
          </div>
        ))}
      </div>

      <div className='grid grid-cols-1 lg:grid-cols-2 gap-2xl'>
        {[0, 1].map(i => (
          <div key={i} className='rounded-2xl border border-border bg-card p-2xl space-y-md'>
            <div className='h-3 w-32 rounded bg-muted' />
            {Array.from({ length: 5 }).map((_, j) => (
              <div key={j} className='flex items-center justify-between py-sm'>
                <div className='flex items-center gap-md'>
                  <div className='h-4 w-4 rounded bg-muted' />
                  <div className='h-3 w-28 rounded bg-muted' />
                </div>
                <div className='h-3 w-16 rounded bg-muted' />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Shows its children only to a merchant whose establishment is on the Pro plan.
 *
 * Until the establishment has loaded, neither the page nor the upsell is shown,
 * only the page-shaped skeleton: the upsell would flash at a Pro merchant, and
 * the page would flash at everyone else. A lookup that failed with nothing
 * loaded is an error with a retry, not the upsell, since the plan is unknown;
 * a refetch that failed after a load keeps rendering by the loaded data. The backend's
 * `ProSubscriptionGuard` enforces the same rule on the data itself.
 */
export function ProGate({ children }: { children: React.ReactNode }) {
  const { data: establishment, isPending, isError, error, refetch } = useMyEstablishment();
  const t = useTranslations('subscription');
  const tc = useTranslations('common');
  const failureCopy = useFailureCopy();
  const [modalOpen, setModalOpen] = useState(false);

  if (isPending) {
    return (
      <div role='status' aria-busy='true' data-testid='pro-gate-loading'>
        <span className='sr-only'>{tc('loading')}</span>
        <div className='motion-safe:animate-pulse'>
          <PlaceholderSkeleton />
        </div>
      </div>
    );
  }

  // Only when there is no answer at all. TanStack Query v5 keeps the last data
  // when a background refetch fails and sets `isError` beside it; the plan is
  // still known from that data, so a Pro merchant keeps the page. `null` is an
  // answer (no establishment), so it is rendered by the data too.
  if (isError && establishment === undefined) {
    const { message, reference } = failureCopy(error, t('proCheckFailed'));
    return (
      <div
        role='alert'
        className='flex flex-col items-center justify-center gap-md py-4xl text-center'
      >
        <CircleAlert aria-hidden='true' className='size-12 text-destructive' />
        <div className='space-y-xxs'>
          <p className='text-sm text-muted-foreground max-w-sm'>{message}</p>
          <FailureReference reference={reference} />
        </div>
        <Button type='button' variant='outline' onClick={() => void refetch()}>
          {tc('retry')}
        </Button>
      </div>
    );
  }

  if (establishment?.subscriptionTier === 'pro') return <>{children}</>;

  return (
    <>
      <div className='relative min-h-[60vh]'>
        <div className='opacity-40 blur-[2px]'>
          <PlaceholderSkeleton />
        </div>
        <div className='absolute inset-0 flex flex-col items-center justify-center'>
          <div className='flex flex-col items-center gap-lg text-center max-w-sm'>
            <div className='h-14 w-14 rounded-2xl bg-primary/10 grid place-items-center'>
              <Lock aria-hidden='true' className='size-7 text-primary' />
            </div>
            <h3 className='text-lg font-semibold text-foreground'>{t('proOnly')}</h3>
            <p className='text-sm text-muted-foreground'>{t('proOnlyDescription')}</p>
            {/* No establishment, nothing to upgrade: the button opened nothing. */}
            {establishment && (
              <button
                type='button'
                onClick={() => setModalOpen(true)}
                className='inline-flex items-center gap-sm rounded-lg bg-primary px-xl py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
              >
                {t('upgradeToPro')}
              </button>
            )}
          </div>
        </div>
      </div>
      {establishment && (
        <SubscriptionModal
          open={modalOpen}
          onOpenChange={setModalOpen}
          establishmentId={establishment._id}
        />
      )}
    </>
  );
}
