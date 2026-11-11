/**
 * The two-step hooks against the real API client, stopped at the transport
 * (an axios adapter): each sends the documented method, path and body, sends
 * cookies, and hands its caller the envelope's `data`, not the envelope.
 * Mocking `settingsService` instead would never run a URL or an unwrap.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { apiClient } from '@/lib/api-client';

import {
  useConfirmMfaSetup,
  useDisableMfa,
  useMfaStatus,
  useRegenerateBackupCodes,
  useStartMfaSetup,
} from '../use-settings';

const spec = JSON.parse(
  readFileSync(join(__dirname, '../../../../../packages/shared/openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, unknown>> };

const sent: InternalAxiosRequestConfig[] = [];
let answer: unknown = null;
const originalAdapter = apiClient.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  return {
    data: { status: 'success', message: 'OK', data: answer },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeAll(() => {
  apiClient.defaults.adapter = adapter;
});
afterAll(() => {
  if (originalAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = originalAdapter;
});
beforeEach(() => {
  sent.length = 0;
  answer = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

/** The one request sent: method, path, parsed body; and the route exists in the API's spec. */
function request() {
  expect(sent).toHaveLength(1);
  const config = sent[0]!;
  const method = (config.method ?? '').toLowerCase();
  const path = config.url ?? '';
  expect(spec.paths[`/api/v1${path}`]?.[method]).toBeDefined();
  expect(config.withCredentials).toBe(true);
  const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  return { method, path, body };
}

it('status: GET /auth/mfa/status, read from the envelope', async () => {
  answer = { isEnabled: true, backupCodesRemaining: 7 };
  const { result } = renderHook(() => useMfaStatus(), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual({ isEnabled: true, backupCodesRemaining: 7 });
  expect(request()).toEqual({ method: 'get', path: '/auth/mfa/status', body: undefined });
});

it.each([
  [
    'setup',
    () => useStartMfaSetup(),
    { currentPassword: 'Current#Pass1' },
    { qrCode: 'data:image/png;base64,QR', otpauthUrl: 'otpauth://x', manualEntryKey: 'JBSW' },
    '/auth/mfa/setup',
  ],
  [
    'verify-setup',
    () => useConfirmMfaSetup(),
    { code: '123456' },
    { backupCodes: ['K7Q2M9XA'] },
    '/auth/mfa/verify-setup',
  ],
  [
    'disable',
    () => useDisableMfa(),
    { code: 'K7Q2M9XA' },
    { isEnabled: false, backupCodesRemaining: 0 },
    '/auth/mfa/disable',
  ],
  [
    'regenerate',
    () => useRegenerateBackupCodes(),
    { code: '654321' },
    { backupCodes: ['P4D8W1ZC'] },
    '/auth/mfa/backup-codes/regenerate',
  ],
] as const)(
  '%s: POST %5$s with the body, read from the envelope',
  async (_name, hook, body, data, path) => {
    answer = data;
    const { result } = renderHook(() => hook(), { wrapper });
    let returned: unknown;
    await act(async () => {
      returned = await (result.current.mutateAsync as (payload: unknown) => Promise<unknown>)(body);
    });
    expect(returned).toEqual(data);
    expect(request()).toEqual({ method: 'post', path, body });
  },
);
