import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { PRIZE_IMAGE_SETTINGS_KEY, type PrizeImageSettings } from '../usePrizeImageSettings';

/** Our storage in the voting form tests, as the API answers it. */
export const TEST_PRIZE_IMAGE_SETTINGS: PrizeImageSettings = {
  storagePrefix: 'https://tftwtest.supabase.co/storage/v1/object/public/uploads/',
  maxUploadMb: 4,
};

/**
 * A query client for the season form tests, holding the prize image settings
 * as if `GET /voting/admin/prize-images/settings` had answered them (none:
 * still unknown). Retries are off so a read that fails settles at once.
 */
export function prizeImageQueryClient(
  settings: PrizeImageSettings | null = TEST_PRIZE_IMAGE_SETTINGS,
): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (settings !== null) {
    client.setQueryData(PRIZE_IMAGE_SETTINGS_KEY, settings);
  }
  return client;
}

export function WithPrizeImageSettings({
  client,
  children,
}: {
  client: QueryClient;
  children: ReactNode;
}) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
