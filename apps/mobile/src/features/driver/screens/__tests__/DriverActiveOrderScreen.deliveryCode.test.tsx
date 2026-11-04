/**
 * Delivering an order: the driver types the customer's code on the active-order
 * screen itself and taps "Delivered" under it (owner rule 2026-11-04: fewest
 * screens, no sheet). A driver always collects the full amount, so no cash
 * figure is asked or sent.
 *
 * What reaches the backend is asserted on the mutation call, and every refusal
 * on the copy the driver reads under the field, in en / fr / ar.
 */

import { OrderStatus } from '@foodwaste/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { makeOutForDeliveryOrder } from '@/test-utils/fixtures/driver';

import DriverActiveOrderScreen from '../DriverActiveOrderScreen';

import type {
  DriverActiveOrderNavigationProp,
  DriverActiveOrderRouteProp,
} from '@/navigation/types';

jest.mock('react-native-maps', () => {
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: View, Marker: View, PROVIDER_GOOGLE: 'google' };
});

type MutateOptions = { onSuccess?: () => void; onError?: (error: unknown) => void };

const mockDeliver = jest.fn<void, [unknown, MutateOptions]>();
const mockState = {
  order: undefined as ReturnType<typeof makeOutForDeliveryOrder> | undefined,
  isDelivering: false,
};

jest.mock('../../hooks/useDriverOrders', () => ({
  useActiveOrder: () => ({ data: mockState.order, isLoading: false }),
  useMarkPickedUp: () => ({ mutate: jest.fn(), isPending: false }),
  useMarkDelivered: () => ({
    mutate: (vars: unknown, options: MutateOptions) => mockDeliver(vars, options),
    isPending: mockState.isDelivering,
  }),
  useUnassignOrder: () => ({ mutate: jest.fn(), isPending: false }),
  useFailDelivery: () => ({ mutate: jest.fn(), isPending: false }),
}));

const mockDispatch = jest.fn();
const navigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  dispatch: mockDispatch,
  addListener: () => () => undefined,
} as unknown as DriverActiveOrderNavigationProp;

const route = {
  key: 'DriverActiveOrder-1',
  name: 'DriverActiveOrder',
  params: { orderId: 'driver-order-1' },
} as unknown as DriverActiveOrderRouteProp;

const renderScreen = () =>
  render(
    <ThemeProvider>
      <DriverActiveOrderScreen navigation={navigation} route={route} />
    </ThemeProvider>,
  );

const codeField = () => screen.getByLabelText(i18next.t('driver.a11yDeliveryCodeInput'));
const deliveredButton = () => screen.getByLabelText(i18next.t('driver.a11yMarkDelivered'));
const isDisabled = () => deliveredButton().props['accessibilityState']?.disabled === true;

const refusal = (status: number, code?: string) => ({
  response: { status, data: { statusCode: status, ...(code ? { code } : {}), message: 'x' } },
});

/** Types the code, taps "Delivered", and has the request fail with `error`. */
const deliverAndFail = (code: string, error: unknown) => {
  fireEvent.changeText(codeField(), code);
  fireEvent.press(deliveredButton());
  const options = mockDeliver.mock.calls.at(-1)?.[1];
  act(() => options?.onError?.(error));
};

beforeAll(() => {
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

beforeEach(() => {
  mockDeliver.mockReset();
  mockDispatch.mockReset();
  mockState.order = makeOutForDeliveryOrder();
  mockState.isDelivering = false;
});

afterEach(async () => {
  await i18next.changeLanguage('en');
});

describe('the code field, by order status', () => {
  // The field belongs to the leg after pickup only; before it the action is
  // "Confirm Pickup" and the driver is nowhere near the customer.
  it.each(Object.values(OrderStatus))('%s', status => {
    mockState.order = makeOutForDeliveryOrder({ status } as never);
    renderScreen();

    const atTheDoor = status === OrderStatus.OUT_FOR_DELIVERY;
    expect(screen.queryByTestId('delivery-code-field') !== null).toBe(atTheDoor);
    expect(screen.queryByLabelText(en.driver.a11yMarkDelivered) !== null).toBe(atTheDoor);
    expect(screen.queryByLabelText(en.driver.a11yConfirmPickup) !== null).toBe(!atTheDoor);
  });
});

describe('the "Delivered" button', () => {
  it.each([
    ['', false],
    ['1', false],
    ['123', false],
    ['0427', true],
    ['12345', false],
    ['123456', true],
  ])('code %p -> enabled %p', (code, enabled) => {
    renderScreen();
    fireEvent.changeText(codeField(), code);

    expect(isDisabled()).toBe(!enabled);
  });

  it('caps the field at six, the longest code still in use, on a number pad', () => {
    renderScreen();

    expect(codeField().props['maxLength']).toBe(6);
    expect(codeField().props['keyboardType']).toBe('number-pad');
  });

  it('sends the code, and only the code - no cash figure', () => {
    renderScreen();
    fireEvent.changeText(codeField(), '0427');
    fireEvent.press(deliveredButton());

    expect(mockDeliver).toHaveBeenCalledTimes(1);
    expect(mockDeliver.mock.calls[0]?.[0]).toEqual({
      orderId: 'driver-order-1',
      deliveryCode: '0427',
    });
  });

  it('sends a code typed in Arabic-Indic digits as ASCII', () => {
    renderScreen();
    fireEvent.changeText(codeField(), '٠٤٢٧');
    fireEvent.press(deliveredButton());

    expect(mockDeliver.mock.calls[0]?.[0]).toEqual({
      orderId: 'driver-order-1',
      deliveryCode: '0427',
    });
  });

  it('does not send an incomplete code even if pressed', () => {
    renderScreen();
    fireEvent.changeText(codeField(), '042');
    fireEvent.press(deliveredButton());

    expect(mockDeliver).not.toHaveBeenCalled();
  });

  // Otherwise a double tap sends the same code twice and counts two attempts.
  it('is disabled, and the field read-only, while the delivery is being sent', () => {
    mockState.isDelivering = true;
    renderScreen();
    fireEvent.changeText(codeField(), '0427');

    expect(isDisabled()).toBe(true);
    expect(codeField().props['editable']).toBe(false);
  });

  it('returns to the order list once delivered', () => {
    renderScreen();
    fireEvent.changeText(codeField(), '0427');
    fireEvent.press(deliveredButton());
    act(() => mockDeliver.mock.calls[0]?.[1].onSuccess?.());

    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0]?.[0]).toMatchObject({
      type: 'RESET',
      payload: { routes: [{ name: 'DriverOrdersList' }] },
    });
  });
});

describe('a refused code, under the field', () => {
  it.each([
    ['a wrong code (400)', refusal(400, 'DELIVERY_CODE_INVALID'), en.driver.deliveryCodeInvalid],
    ['a locked order (403)', refusal(403, 'DELIVERY_LOCKED'), en.driver.deliveryLocked],
    ['any other failure', refusal(500), en.driver.deliveryFailedBody],
  ])('%s', (_label, error, copy) => {
    renderScreen();
    deliverAndFail('0000', error);

    expect(screen.getByText(copy)).toBeTruthy();
    // Never the API's own code or wording.
    expect(screen.queryByText('DELIVERY_CODE_INVALID')).toBeNull();
    expect(screen.queryByText('x')).toBeNull();
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  // A typo is one digit to fix, not the whole code to retype.
  it('keeps the code the driver typed', () => {
    renderScreen();
    deliverAndFail('0000', refusal(400, 'DELIVERY_CODE_INVALID'));

    expect(codeField().props['value']).toBe('0000');
  });

  it('clears as soon as the driver edits the code', () => {
    renderScreen();
    deliverAndFail('0000', refusal(400, 'DELIVERY_CODE_INVALID'));
    fireEvent.changeText(codeField(), '000');

    expect(screen.queryByText(en.driver.deliveryCodeInvalid)).toBeNull();
  });

  it('clears when the driver sends again', () => {
    renderScreen();
    deliverAndFail('0000', refusal(400, 'DELIVERY_CODE_INVALID'));
    fireEvent.press(deliveredButton());

    expect(screen.queryByText(en.driver.deliveryCodeInvalid)).toBeNull();
    expect(mockDeliver).toHaveBeenCalledTimes(2);
  });

  describe.each([
    ['fr', fr],
    ['ar', ar],
  ] as const)('in %s', (locale, bundle) => {
    it.each([
      ['DELIVERY_CODE_INVALID', 400, bundle.driver.deliveryCodeInvalid],
      ['DELIVERY_LOCKED', 403, bundle.driver.deliveryLocked],
    ] as const)('%s reads in the driver language', async (code, status, copy) => {
      await i18next.changeLanguage(locale);
      renderScreen();
      deliverAndFail('0000', refusal(status, code));

      expect(screen.getByText(copy)).toBeTruthy();
    });
  });
});

describe('after pickup', () => {
  it('keeps "Report a problem" beside the code', () => {
    renderScreen();

    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
    // The footer button (the sheet it opens carries the same label).
    expect(screen.getAllByLabelText(en.driver.reportProblem).length).toBeGreaterThan(0);
  });

  it('never shows a cash field', () => {
    renderScreen();

    expect(screen.queryByText('Cash received')).toBeNull();
    expect(screen.queryByDisplayValue(/\./)).toBeNull();
  });
});
