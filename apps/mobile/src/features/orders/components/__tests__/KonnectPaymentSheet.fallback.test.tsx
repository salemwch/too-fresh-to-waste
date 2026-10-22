/**
 * KonnectPaymentSheet without the native WebView module: the payment page
 * opens in the browser, whose result the app cannot see. The sheet reports
 * "closed" either way, so OrderDetails asks the server, then confirms or
 * offers to finish paying. It used to report "success" when the browser
 * opened and "failed" when it did not; neither was known.
 *
 * A file of its own: the WebView module has to be missing from the first
 * require, which a shared module registry cannot undo for one test.
 */

import { render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Linking } from 'react-native';

import { KonnectPaymentSheet } from '../KonnectPaymentSheet';

jest.mock('react-native-webview', () => {
  throw new Error('native module missing');
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const PAY_URL = 'https://konnect.pay/checkout/abc';

afterEach(() => jest.restoreAllMocks());

describe.each([
  ['opens', () => Promise.resolve()],
  ['cannot be opened', () => Promise.reject(new Error('No activity found'))],
])('without the native WebView, when the browser %s', (_label, openImpl) => {
  it('opens the payment page in the browser and reports "closed" once', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockImplementation(openImpl);
    const onResult = jest.fn();

    const { toJSON } = render(<KonnectPaymentSheet visible payUrl={PAY_URL} onResult={onResult} />);

    expect(toJSON()).toBeNull();
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('closed'));
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(PAY_URL);
  });
});

it('does nothing while hidden', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const onResult = jest.fn();

  render(<KonnectPaymentSheet visible={false} payUrl={PAY_URL} onResult={onResult} />);
  await Promise.resolve();

  expect(openURL).not.toHaveBeenCalled();
  expect(onResult).not.toHaveBeenCalled();
});
