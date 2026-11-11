'use client';

import { useTranslations } from 'next-intl';
import { PencilLine } from 'lucide-react';
import {
  DEFAULT_ESTABLISHMENT_LOCATION_SOURCE,
  type EstablishmentLocationSource,
} from '@foodwaste/shared';

import { Badge } from '@/components/ui/badge';

/**
 * "Added by hand" on the admin review of an establishment whose merchant
 * entered the business themselves (it is not on Google Maps). Such a business
 * has no place id, so nothing refused a duplicate: the reviewer checks.
 * Nothing is shown for a Google Maps business, or when the field is absent
 * (read as `google_places`, as the API does).
 */
export function LocationSourceBadge({
  source,
}: {
  source: EstablishmentLocationSource | undefined;
}) {
  const t = useTranslations('dashboard.admin.establishments');
  if ((source ?? DEFAULT_ESTABLISHMENT_LOCATION_SOURCE) !== 'manual') return null;
  return (
    <Badge variant='outline' className='gap-xs font-medium' title={t('addedByHandHint')}>
      <PencilLine className='size-3 shrink-0' aria-hidden='true' />
      {t('addedByHand')}
    </Badge>
  );
}
