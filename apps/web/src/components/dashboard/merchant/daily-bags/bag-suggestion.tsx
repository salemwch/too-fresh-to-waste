'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useBagSuggestions, useDismissSuggestion } from '@/hooks/use-daily-bags';
import type { BagSuggestion as Suggestion } from '@/services/availability.service';

import { BagListingForm } from './bag-listing-form';

interface BagSuggestionProps {
  establishmentId: string;
}

/**
 * "You put {name} on sale {n} days running. Make it a daily bag?", inside
 * Today's Surprise Bags. One suggestion at a time, the most recent first. Yes
 * opens the bag form filled from the offer; Not now hides it for 14 days.
 * Nothing shows while it loads, when there is none, or when it cannot be read:
 * it is a suggestion, and the card around it says how the bags themselves are.
 */
export function BagSuggestion({ establishmentId }: BagSuggestionProps) {
  const t = useTranslations('dashboard.dailyBags.suggestion');
  const lineId = useId();
  const suggestions = useBagSuggestions(establishmentId);
  const { mutate: dismiss } = useDismissSuggestion(establishmentId);
  // The suggestion the form was opened from: kept while the form is open,
  // whatever the list does meanwhile.
  const [accepting, setAccepting] = useState<Suggestion | null>(null);

  const first = suggestions[0];

  return (
    <>
      {first && (
        <div
          role='group'
          aria-labelledby={lineId}
          className='mb-md flex flex-col gap-sm rounded-xl border border-primary-500/15 bg-primary-500/5 p-md sm:flex-row sm:items-center'
        >
          <Sparkles size={20} aria-hidden='true' className='shrink-0 text-primary-500' />
          <p id={lineId} className='min-w-0 flex-1 text-sm text-primary-500 break-words'>
            {t('line', { name: first.listing.name, count: first.days.length })}
          </p>
          <div className='flex shrink-0 gap-sm'>
            <Button size='lg' className='px-md' onClick={() => setAccepting(first)}>
              {t('yes')}
            </Button>
            <Button size='lg' variant='ghost' className='px-md' onClick={() => dismiss(first.key)}>
              {t('notNow')}
            </Button>
          </div>
        </div>
      )}
      {accepting && (
        <BagListingForm
          establishmentId={establishmentId}
          listing={null}
          suggested={accepting.listing}
          onClose={() => setAccepting(null)}
        />
      )}
    </>
  );
}
