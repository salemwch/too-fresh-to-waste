import { render, fireEvent, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Linking } from 'react-native';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MockText = ({ children, style }: { children?: unknown; style?: any }) =>
    mockReact.createElement(mockRN.Text, { style }, children as React.ReactNode);
  const MockIcon = () => mockReact.createElement(mockRN.View, null);
  return { Text: MockText, Icon: MockIcon };
});

/* colorTokens is deliberately NOT mocked.
 *
 * It is a pure constants module with no native dependency, so there was nothing
 * to stub - and the stub only carried `base.primary`. When MD2 replaced this
 * component's raw greys with `base.neutral` reads, the partial mock made the
 * whole suite fail to load. A fake of a constant can only ever drift from it. */

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

jest.mock('react-native-webview', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  const MockWebView = (props: Record<string, unknown>) =>
    mockReact.createElement(mockRN.View, { testID: 'webview', ...props });
  return { __esModule: true, default: MockWebView, WebView: MockWebView };
});

import { classifyPaymentRedirect, KonnectPaymentSheet } from '../KonnectPaymentSheet';

const PAY_URL = 'https://konnect.pay/checkout/abc';

type LoadHandler = (event: { url: string }) => boolean;

const renderSheet = (onResult = jest.fn()) => {
  const utils = render(<KonnectPaymentSheet visible payUrl={PAY_URL} onResult={onResult} />);
  const handler = utils.getByTestId('webview').props['onShouldStartLoadWithRequest'] as LoadHandler;
  return { ...utils, onResult, handler };
};

describe('classifyPaymentRedirect', () => {
  it.each([
    ['toofreshtowaste://order-payment-success?orderId=abc', 'success'],
    ['toofreshtowaste://order-payment-failed?orderId=abc', 'failed'],
    // The scheme is backend configuration: any non-web scheme counts.
    ['foodwaste://order-payment-success?orderId=abc', 'success'],
    ['tftw-staging://order-payment-failed', 'failed'],
    ['toofreshtowaste:///order-payment-success', 'success'],
    ['toofreshtowaste://app/order-payment-success/abc', 'success'],
    ['toofreshtowaste://order-payment-success#done', 'success'],
    // A token in the query string is not the return URL.
    ['toofreshtowaste://somewhere?next=order-payment-success', 'external'],
    ['intent://scan/#Intent;scheme=bankapp;end', 'external'],
    ['tel:+21670000000', 'external'],
    ['mailto:help@example.com', 'external'],
    // Web pages load in the sheet, even one whose path looks like a return URL.
    ['https://konnect.network/gateway/pay', 'web'],
    ['http://konnect.network/order-payment-success', 'web'],
    ['HTTPS://KONNECT.NETWORK/x', 'web'],
    ['about:blank', 'web'],
  ])('%s -> %s', (url, expected) => {
    expect(classifyPaymentRedirect(url)).toBe(expected);
  });
});

describe('KonnectPaymentSheet', () => {
  afterEach(() => jest.restoreAllMocks());

  it('renders a WebView with the payment URL when visible', () => {
    const { getByTestId } = renderSheet();
    const webview = getByTestId('webview');
    expect(webview.props['source']).toEqual({ uri: PAY_URL });
    // Every scheme must reach our handler: with a narrower list, a return URL
    // on another scheme is handed to the OS before the handler runs.
    expect(webview.props['originWhitelist']).toEqual(['*']);
  });

  it('does not render when not visible', () => {
    const { queryByTestId } = render(
      <KonnectPaymentSheet visible={false} payUrl={PAY_URL} onResult={jest.fn()} />,
    );
    expect(queryByTestId('webview')).toBeNull();
  });

  it('does not render with an empty payUrl', () => {
    const { queryByTestId } = render(
      <KonnectPaymentSheet visible payUrl='' onResult={jest.fn()} />,
    );
    expect(queryByTestId('webview')).toBeNull();
  });

  it('reports "success" for the success return URL and blocks the load', () => {
    const { handler, onResult } = renderSheet();

    expect(handler({ url: 'toofreshtowaste://order-payment-success?orderId=abc123' })).toBe(false);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith('success');
  });

  it('reports "failed" for the fail return URL and blocks the load', () => {
    const { handler, onResult } = renderSheet();

    expect(handler({ url: 'toofreshtowaste://order-payment-failed?orderId=abc123' })).toBe(false);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith('failed');
  });

  it('recognises the return URL on another scheme', () => {
    const { handler, onResult } = renderSheet();

    expect(handler({ url: 'foodwaste://order-payment-success?orderId=abc123' })).toBe(false);
    expect(onResult).toHaveBeenCalledWith('success');
  });

  it('reports once, even when the return URL loads twice or close follows it', () => {
    const { handler, onResult, getByLabelText } = renderSheet();

    handler({ url: 'toofreshtowaste://order-payment-success?orderId=abc123' });
    handler({ url: 'toofreshtowaste://order-payment-success?orderId=abc123' });
    fireEvent.press(getByLabelText('Close payment'));

    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith('success');
  });

  it('allows normal HTTPS navigations', () => {
    const { handler, onResult } = renderSheet();

    expect(handler({ url: 'https://konnect.network/checkout/step2' })).toBe(true);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('hands another app link to the OS without reporting anything', () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const { handler, onResult } = renderSheet();

    expect(handler({ url: 'tel:+21670000000' })).toBe(false);
    expect(openURL).toHaveBeenCalledWith('tel:+21670000000');
    expect(onResult).not.toHaveBeenCalled();
  });

  it('reports "closed" - not a failure - when the close button is pressed', async () => {
    const { getByLabelText, onResult } = renderSheet();

    fireEvent.press(getByLabelText('Close payment'));
    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith('closed');
  });

  it('reports "closed" on Android back', () => {
    const { UNSAFE_getByType, onResult } = renderSheet();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Modal } = require('react-native') as typeof import('react-native');

    (UNSAFE_getByType(Modal).props as { onRequestClose: () => void }).onRequestClose();

    expect(onResult).toHaveBeenCalledWith('closed');
  });

  it('titles the sheet with translated copy', () => {
    const { getByText } = renderSheet();
    expect(getByText('Secure Payment')).toBeTruthy();
  });
});
