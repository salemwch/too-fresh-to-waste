/**
 * `usePrizeImageSettings` against the real API client, stopped at the
 * transport (an axios adapter), as `voting-prize-image.service.test.ts` does
 * for the upload. The form tests mock `votingAdminService` away, so only this
 * would notice a wrong path or the envelope read at the wrong depth
 * (`res.data.data`, not `res.data`).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import type { ReactNode } from 'react';

import { apiClient } from '@/lib/api-client';

import { TEST_PRIZE_IMAGE_SETTINGS } from '../__testing__/prize-image-settings';
import { usePrizeImageSettings } from '../usePrizeImageSettings';

const sent: InternalAxiosRequestConfig[] = [];
const originalAdapter = apiClient.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  return {
    data: {
      status: 200,
      message: 'Success',
      data: TEST_PRIZE_IMAGE_SETTINGS,
      timestamp: '2026-11-24T10:00:00.000Z',
    },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

beforeAll(() => {
  apiClient.defaults.adapter = adapter;
});
afterAll(() => {
  if (originalAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = originalAdapter;
});
beforeEach(() => {
  sent.length = 0;
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('usePrizeImageSettings', () => {
  it('reads the documented route once and answers the settings inside the envelope', async () => {
    const { result } = renderHook(() => usePrizeImageSettings(), { wrapper });

    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual(TEST_PRIZE_IMAGE_SETTINGS));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('get');
    expect(sent[0]?.url).toBe('/voting/admin/prize-images/settings');
  });
});
