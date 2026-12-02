'use client';

import { motion } from 'framer-motion';
import { CircleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FailureReference } from '@/components/failure-reference';
import type { FailureCopy } from '@/lib/use-failure-copy';

/**
 * A merchant section that could not load, in place of its content: the
 * server's reason with its reference (`useFailureCopy`), and a retry when the
 * section has one (DESIGN.md §15.4).
 */
export function MerchantErrorState({
  failure,
  onRetry,
}: {
  failure: FailureCopy;
  onRetry?: () => void;
}) {
  const tCommon = useTranslations('common');
  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <div className='flex flex-col items-center justify-center py-6xl gap-md text-center'>
        <CircleAlert className='size-12 text-muted-foreground' aria-hidden='true' />
        <div className='space-y-xxs'>
          <p className='text-sm text-muted-foreground'>{failure.message}</p>
          <FailureReference reference={failure.reference} />
        </div>
        {onRetry && (
          <Button variant='outline' size='sm' onClick={onRetry}>
            {tCommon('retry')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** A failed read above content that still shows: the reason and its reference, inline. */
export function MerchantErrorBanner({ failure }: { failure: FailureCopy }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className='flex items-center gap-md rounded-xl bg-destructive/10 border border-destructive/20 p-[16px]'
    >
      <CircleAlert size={18} className='text-destructive shrink-0' aria-hidden='true' />
      <div>
        <p className='text-sm text-destructive'>{failure.message}</p>
        <FailureReference reference={failure.reference} />
      </div>
    </motion.div>
  );
}
