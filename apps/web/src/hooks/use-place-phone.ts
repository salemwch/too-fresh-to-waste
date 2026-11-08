'use client';

import { useQuery } from '@tanstack/react-query';

import { listingPhoneDigits } from '@/components/merchant-signup/signup-phone';
import { geolocationService } from '@/services/geolocation.service';

const NO_PHONE = { digits: null, loading: false } as const;

/**
 * The phone a business's Google listing shows, as the sign-up's national
 * digits, or `null` when it shows none, shows a number outside Tunisia, or
 * cannot be read: the form then asks for one. Read once per place while the
 * page is open; the API never caches it (Google's terms).
 */
export function usePlacePhone(placeId: string): { digits: string | null; loading: boolean } {
  const { data, isPending } = useQuery({
    queryKey: ['geolocation', 'place-phone', placeId],
    queryFn: async () => {
      const response = await geolocationService.getPlacePhone(placeId);
      return listingPhoneDigits(response.data.data.phoneNumber);
    },
    enabled: placeId !== '',
    staleTime: Infinity,
    retry: false,
  });
  if (placeId === '') return NO_PHONE;
  return { digits: data ?? null, loading: isPending };
}
