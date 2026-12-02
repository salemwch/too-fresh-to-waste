'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { ConfirmActionDialog } from '@/components/dashboard/admin/confirm-action-dialog';
import { useLiftPublishingStop } from '@/hooks/use-admin';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';
import type { AdminPublishingStop } from '@/types/admin';

/** One toast for a lift the API refused, taken down by the next lift that goes through. */
const liftError = actionErrorToast('admin-publishing-stop-lift-error');

interface PublishingStopPanelProps {
  establishmentId: string;
  stop: AdminPublishingStop;
}

/**
 * Today's stop of an establishment's publications, on its detail: an
 * administrator cancelled one of its offers, so it puts nothing on sale until
 * tomorrow. Says when, by whom and for which offer, and lets an administrator
 * lift it after a confirmation (the stop was someone's deliberate decision).
 * Shown only while a stop holds today; the backend sends null otherwise.
 */
export function PublishingStopPanel({ establishmentId, stop }: PublishingStopPanelProps) {
  const t = useTranslations('dashboard.admin.establishments.publishingStop');
  const fmt = useFormat();
  const lift = useLiftPublishingStop();
  const failureCopy = useFailureCopy();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const titleId = useId();
  const time = fmt.time(stop.at) ?? MISSING_COUNT;

  const confirmLift = () => {
    lift.mutate(establishmentId, {
      onSuccess: result => {
        liftError.clear();
        setConfirmOpen(false);
        toast.success(result.lifted ? t('lifted') : t('alreadyLifted'));
      },
      onError: error => {
        const { message, reference } = failureCopy(error, t('liftFailed'));
        liftError.show(message, reference);
      },
    });
  };

  return (
    <section
      aria-labelledby={titleId}
      className='space-y-sm rounded-lg border border-warning/30 bg-warning/5 px-md py-sm'
    >
      <div className='flex items-start gap-sm'>
        <Ban className='mt-xxs size-4 shrink-0 text-warning' aria-hidden />
        <div className='space-y-xs'>
          <p id={titleId} className='text-xs font-semibold'>
            {t('title')}
          </p>
          <p className='text-xs text-muted-foreground'>{t('body')}</p>
          <p className='text-xs'>
            {stop.cancelledOfferTitle !== null
              ? t('cancelledOffer', { title: stop.cancelledOfferTitle })
              : t('cancelledOfferGone')}
          </p>
          <p className='text-xs text-muted-foreground'>
            {stop.stoppedByEmail !== null
              ? t('stoppedAt', { time, email: stop.stoppedByEmail })
              : t('stoppedAtNoAdmin', { time })}
          </p>
        </div>
      </div>
      <Button
        size='sm'
        variant='outline'
        className='w-full text-xs'
        onClick={() => setConfirmOpen(true)}
      >
        {t('lift')}
      </Button>
      <ConfirmActionDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('confirmTitle')}
        description={t('confirmDescription')}
        confirmLabel={t('lift')}
        variant='default'
        isLoading={lift.isPending}
        onConfirm={confirmLift}
      />
    </section>
  );
}
