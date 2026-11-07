/**
 * The server switches as the app reads them (`GET /config/features`).
 *
 * Money defaults off, kill switches default on: a switch the app could not
 * read must not hide sign-up or delivery, and the API refuses anyway when one
 * is off. A refusal (403 with a switch code) makes the app read them again.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import axios from 'axios';
import React from 'react';

import { noteFeatureSwitchRefusal } from '../featureSwitchRefusal';
import { toFeatureFlags, useFeatureFlags } from '../useFeatureFlags';

jest.mock('axios');
const mockedGet = axios.get as jest.Mock;

const ALL_ON = {
  onlinePayment: true,
  deliveryOrders: true,
  googleSignIn: true,
  googleSignup: true,
  newSignups: true,
};
const DEFAULTS = { ...ALL_ON, onlinePayment: false };

const refusal = (status: number, code: string) => ({
  isAxiosError: true,
  response: { status, data: { code, message: 'off' } },
});

beforeEach(() => {
  mockedGet.mockReset();
  // The automock stubs isAxiosError; the signal branches on the real one.
  (axios.isAxiosError as unknown as jest.Mock).mockImplementation(
    (e: unknown) => (e as { isAxiosError?: boolean })?.isAxiosError === true,
  );
});

const renderFlags = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useFeatureFlags(), { wrapper });
};

describe('toFeatureFlags', () => {
  it('takes every boolean the server sent', () => {
    const off = {
      onlinePayment: true,
      deliveryOrders: false,
      googleSignIn: false,
      googleSignup: false,
      newSignups: false,
    };
    expect(toFeatureFlags(off)).toEqual(off);
  });

  it('reads an API from before the switches as "on" for each of them', () => {
    expect(toFeatureFlags({ onlinePayment: true })).toEqual(ALL_ON);
  });

  it.each([[null], [undefined], ['oops'], [[]]])('reads %p as the defaults', payload => {
    expect(toFeatureFlags(payload)).toEqual(DEFAULTS);
  });

  it('ignores a field that is not a boolean ("false" as a string is not off)', () => {
    expect(toFeatureFlags({ deliveryOrders: 'false', onlinePayment: 'true' })).toEqual(DEFAULTS);
  });
});

describe('useFeatureFlags', () => {
  it('offers the kill-switch features and not online payment before the answer lands', () => {
    mockedGet.mockReturnValue(new Promise(() => undefined));
    const { result } = renderFlags();

    expect(result.current).toEqual(DEFAULTS);
  });

  it('keeps those defaults when the request fails', async () => {
    mockedGet.mockRejectedValue(new Error('Network Error'));
    const { result } = renderFlags();

    await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual(DEFAULTS);
  });

  it('follows what the server says', async () => {
    mockedGet.mockResolvedValue({ data: { data: { ...ALL_ON, deliveryOrders: false } } });
    const { result } = renderFlags();

    await waitFor(() => expect(result.current.deliveryOrders).toBe(false));
    expect(result.current.onlinePayment).toBe(true);
  });

  it('reads the switches again after the API refuses a switched-off feature', async () => {
    mockedGet.mockResolvedValueOnce({ data: { data: ALL_ON } });
    const { result } = renderFlags();
    await waitFor(() => expect(result.current.deliveryOrders).toBe(true));

    mockedGet.mockResolvedValueOnce({ data: { data: { ...ALL_ON, deliveryOrders: false } } });
    act(() => noteFeatureSwitchRefusal(refusal(403, 'DELIVERY_UNAVAILABLE')));

    await waitFor(() => expect(result.current.deliveryOrders).toBe(false));
    expect(mockedGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another 403', refusal(403, 'FORBIDDEN')],
    ['a switch code on another status', refusal(400, 'DELIVERY_UNAVAILABLE')],
    ['no response', new Error('Network Error')],
  ])('does not read them again for %s', async (_label, error) => {
    mockedGet.mockResolvedValue({ data: { data: ALL_ON } });
    renderFlags();
    await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(1));

    act(() => noteFeatureSwitchRefusal(error));
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });

    expect(mockedGet).toHaveBeenCalledTimes(1);
  });
});
