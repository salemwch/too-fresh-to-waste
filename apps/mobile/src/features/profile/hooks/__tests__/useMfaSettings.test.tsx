/**
 * Turning two-step off writes the server's new status into the cache, but
 * only into the cache of the account that asked: an answer landing after a
 * sign-out (the client was cleared), or after another account signed in and
 * read its own status, is dropped (performance.md "No visible wait").
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { authKeys } from '@/features/auth/queryKeys';

import { useDisableMfa } from '../useMfaSettings';

const mockDisable = jest.fn();
jest.mock('../../services/mfaSettingsService', () => ({
  mfaSettingsService: { disable: (code: string) => mockDisable(code) },
}));

const ON = { isEnabled: true, backupCodesRemaining: 7 };
const OFF = { isEnabled: false, backupCodesRemaining: 0 };
const OTHER_ACCOUNT = { isEnabled: true, backupCodesRemaining: 3 };

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

/** A request the test answers when it chooses. */
function pendingAnswer() {
  let answer!: (status: typeof OFF) => void;
  mockDisable.mockReturnValue(new Promise(resolve => (answer = resolve)));
  return (status: typeof OFF) => answer(status);
}

beforeEach(() => {
  mockDisable.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(authKeys.mfaStatus(), ON);
});

afterEach(() => client.clear());

it('the answer is the new status of the account that asked', async () => {
  mockDisable.mockResolvedValue(OFF);
  const { result } = renderHook(() => useDisableMfa(), { wrapper });
  await act(async () => {
    await result.current.mutateAsync('654321');
  });
  expect(mockDisable).toHaveBeenCalledWith('654321');
  expect(client.getQueryData(authKeys.mfaStatus())).toEqual(OFF);
});

it('signed out while it ran: the cleared cache stays empty', async () => {
  const answer = pendingAnswer();
  const { result } = renderHook(() => useDisableMfa(), { wrapper });
  let done!: Promise<unknown>;
  act(() => {
    done = result.current.mutateAsync('654321');
  });
  client.clear();
  await act(async () => {
    answer(OFF);
    await done;
  });
  expect(client.getQueryData(authKeys.mfaStatus())).toBeUndefined();
});

it('another account signed in meanwhile: its status is not overwritten', async () => {
  const answer = pendingAnswer();
  const { result } = renderHook(() => useDisableMfa(), { wrapper });
  let done!: Promise<unknown>;
  act(() => {
    done = result.current.mutateAsync('654321');
  });
  client.clear();
  client.setQueryData(authKeys.mfaStatus(), OTHER_ACCOUNT);
  await act(async () => {
    answer(OFF);
    await done;
  });
  expect(client.getQueryData(authKeys.mfaStatus())).toEqual(OTHER_ACCOUNT);
});

it('a status read again meanwhile, same account: the answer is still written', async () => {
  const answer = pendingAnswer();
  const { result } = renderHook(() => useDisableMfa(), { wrapper });
  let done!: Promise<unknown>;
  act(() => {
    done = result.current.mutateAsync('654321');
  });
  client.setQueryData(authKeys.mfaStatus(), { ...ON });
  await act(async () => {
    answer(OFF);
    await done;
  });
  expect(client.getQueryData(authKeys.mfaStatus())).toEqual(OFF);
});
