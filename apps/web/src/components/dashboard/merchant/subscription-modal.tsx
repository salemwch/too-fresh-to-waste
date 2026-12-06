'use client';

import { useState } from 'react';
import { Check, CreditCard, LoaderCircle, Star } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  SUBSCRIPTION_VAT_PERCENT,
  subscriptionPrice,
  type SubscriptionCycle,
  type SubscriptionTier,
} from '@foodwaste/shared';
import { useFormat } from '@/lib/use-format';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import { subscriptionService } from '@/services/subscription.service';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';

type Tier = SubscriptionTier;
type Cycle = SubscriptionCycle;

const dinars = (millimes: number): number => millimes / 1000;

const STANDARD_FEATURES = [
  'standardFeature1',
  'standardFeature2',
  'standardFeature3',
  'standardFeature4',
  'standardFeature5',
] as const;

const PRO_FEATURES = [
  'proFeature1',
  'proFeature2',
  'proFeature3',
  'proFeature4',
  'proFeature5',
] as const;

/**
 * A plan's price as the owner set it to be read (2026-11-05): the price per
 * day, large, then what one payment bills, both before tax (HT), then what is
 * actually paid with TVA. Every figure comes from the one price table the
 * server charges from (`@foodwaste/shared`), never typed here.
 */
function PlanPrice({ tier, cycle }: { tier: Tier; cycle: Cycle }) {
  const t = useTranslations('subscription');
  const fmt = useFormat();
  const price = subscriptionPrice(tier, cycle);
  return (
    <div className='space-y-xs'>
      <p className='flex flex-wrap items-baseline gap-xs'>
        <span className='text-3xl font-bold tabular-nums text-foreground'>
          {fmt.money(dinars(price.perDayHtMillimes))}
        </span>
        <span className='text-sm text-muted-foreground'>{t('perDayExclVat')}</span>
      </p>
      <p className='text-sm tabular-nums text-muted-foreground'>
        {t(cycle === 'monthly' ? 'billedMonthlyExclVat' : 'billedYearlyExclVat', {
          amount: fmt.money(dinars(price.htMillimes)),
        })}
      </p>
      <p className='text-xs tabular-nums text-muted-foreground'>
        {t('paidWithVat', {
          amount: fmt.money(dinars(price.ttcMillimes)),
          vat: fmt.percent(SUBSCRIPTION_VAT_PERCENT / 100),
        })}
      </p>
    </div>
  );
}

export function SubscriptionModal({
  open,
  onOpenChange,
  establishmentId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  establishmentId: string;
}) {
  const t = useTranslations('subscription');
  const failureCopy = useFailureCopy();
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<FailureCopy | null>(null);

  async function handleSubscribe(tier: Tier) {
    setLoading(`${tier}-${cycle}`);
    setError(null);
    try {
      const response = await subscriptionService.initiatePayment(tier, cycle, establishmentId);
      const { payUrl } = response.data.data;
      window.location.href = payUrl;
    } catch (err) {
      setError(failureCopy(err, t('errorGeneric')));
      setLoading(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-2xl max-h-[90vh] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>{t('choosePlan')}</DialogTitle>
          <DialogDescription>{t('expiredDescription')}</DialogDescription>
        </DialogHeader>

        {/* Cycle toggle */}
        <div className='flex items-center justify-center gap-xs rounded-lg bg-muted p-xs w-fit mx-auto'>
          <button
            type='button'
            onClick={() => setCycle('monthly')}
            className={`rounded-md px-xl py-sm text-sm font-medium transition-colors ${
              cycle === 'monthly'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('monthly')}
          </button>
          <button
            type='button'
            onClick={() => setCycle('yearly')}
            className={`rounded-md px-xl py-sm text-sm font-medium transition-colors ${
              cycle === 'yearly'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('yearly')}
          </button>
        </div>

        {/* Plan cards */}
        <div className='grid grid-cols-1 sm:grid-cols-2 gap-lg'>
          {/* Standard */}
          <div className='rounded-xl border border-border bg-card p-xl space-y-lg'>
            <div>
              <h4 className='font-semibold text-base text-foreground'>{t('standardPlan')}</h4>
              <p className='text-sm text-muted-foreground mt-xs'>{t('standardDescription')}</p>
            </div>
            <PlanPrice tier='standard' cycle={cycle} />
            <ul className='space-y-sm'>
              {STANDARD_FEATURES.map(key => (
                <li key={key} className='flex items-start gap-sm text-sm text-foreground'>
                  <Check className='size-4 text-green-600 shrink-0 mt-xxs' />
                  {t(key)}
                </li>
              ))}
            </ul>
            <button
              type='button'
              onClick={() => handleSubscribe('standard')}
              disabled={loading !== null}
              className='w-full inline-flex items-center justify-center gap-sm rounded-lg border border-primary bg-transparent px-lg py-2.5 text-sm font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50'
            >
              {loading === `standard-${cycle}` ? (
                <LoaderCircle className='size-4 animate-spin' />
              ) : (
                <CreditCard className='size-4' />
              )}
              {loading === `standard-${cycle}` ? t('subscribing') : t('subscribe')}
            </button>
          </div>

          {/* Pro */}
          <div className='rounded-xl border-2 border-primary bg-card p-xl space-y-lg relative'>
            <span className='absolute -top-md end-lg inline-flex items-center gap-xs rounded-full bg-primary px-md py-xs text-xs font-semibold text-primary-foreground'>
              <Star className='size-3' />
              {t('popular')}
            </span>
            <div>
              <h4 className='font-semibold text-base text-foreground'>{t('proPlan')}</h4>
              <p className='text-sm text-muted-foreground mt-xs'>{t('proDescription')}</p>
            </div>
            <PlanPrice tier='pro' cycle={cycle} />
            <ul className='space-y-sm'>
              {PRO_FEATURES.map(key => (
                <li key={key} className='flex items-start gap-sm text-sm text-foreground'>
                  <Check className='size-4 text-green-600 shrink-0 mt-xxs' />
                  {t(key)}
                </li>
              ))}
            </ul>
            <button
              type='button'
              onClick={() => handleSubscribe('pro')}
              disabled={loading !== null}
              className='w-full inline-flex items-center justify-center gap-sm rounded-lg bg-primary px-lg py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50'
            >
              {loading === `pro-${cycle}` ? (
                <LoaderCircle className='size-4 animate-spin' />
              ) : (
                <CreditCard className='size-4' />
              )}
              {loading === `pro-${cycle}` ? t('subscribing') : t('subscribe')}
            </button>
          </div>
        </div>

        {error && (
          <div role='alert' className='space-y-xxs text-center'>
            <p className='text-sm text-destructive'>{error.message}</p>
            <FailureReference reference={error.reference} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
