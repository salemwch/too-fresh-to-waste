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
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';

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
  const { View: MapStub } = jest.requireActual('react-native');
  return { __esModule: true, default: MapStub, Marker: MapStub, PROVIDER_GOOGLE: 'google' };
});

type MutateOptions = { onSuccess?: () => void; onError?: (error: unknown) => void };

const mockDeliver = jest.fn<void, [unknown, MutateOptions]>();
const mockRefetch = jest.fn();
const mockState = {
  order: undefined as ReturnType<typeof makeOutForDeliveryOrder> | null | undefined,
  isFetching: false,
  isDelivering: false,
};

jest.mock('../../hooks/useDriverOrders', () => ({
  useActiveOrder: () => ({
    data: mockState.order,
    isLoading: false,
    isFetching: mockState.isFetching,
    refetch: mockRefetch,
  }),
  useMarkPickedUp: () => ({ mutate: jest.fn(), isPending: false }),
  useMarkDelivered: () => ({
    mutate: (vars: unknown, options: MutateOptions) => mockDeliver(vars, options),
    isPending: mockState.isDelivering,
  }),
  useUnassignOrder: () => ({ mutate: jest.fn(), isPending: false }),
  useFailDelivery: () => ({ mutate: jest.fn(), isPending: false }),
  useSendDriverReport: () => ({ mutate: jest.fn(), isPending: false, reset: jest.fn() }),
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

const screenWith = (screenRoute: DriverActiveOrderRouteProp = route) => (
  <ThemeProvider>
    <DriverActiveOrderScreen navigation={navigation} route={screenRoute} />
  </ThemeProvider>
);

const renderScreen = (screenRoute?: DriverActiveOrderRouteProp) => render(screenWith(screenRoute));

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
  mockRefetch.mockReset();
  mockState.order = makeOutForDeliveryOrder();
  mockState.isFetching = false;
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

  it('asks for a number pad', () => {
    renderScreen();

    expect(codeField().props['keyboardType']).toBe('number-pad');
  });

  // The cap lives in `toHandoverCodeInput`, after normalising. A native maxLength
  // cuts the raw text first: "١٢٣ ٤٥٦" (seven characters, six digits) would
  // lose its last digit before the app ever saw it.
  it('has no raw character cap on the field', () => {
    renderScreen();

    expect(codeField().props['maxLength']).toBeUndefined();
  });

  it.each([
    ['١٢٣ ٤٥٦', '123456'],
    ['12 34 56', '123456'],
    ['٠٤ ٢٧', '0427'],
    ['1234567', '123456'],
  ])('a paste of %p sends %p', (pasted, sent) => {
    renderScreen();
    fireEvent.changeText(codeField(), pasted);
    fireEvent.press(deliveredButton());

    expect(mockDeliver.mock.calls[0]?.[0]).toEqual({
      orderId: 'driver-order-1',
      deliveryCode: sent,
    });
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

  // isPending only flips on the next render, so two taps in one frame both pass
  // the disabled check: the second would count a second attempt on the code.
  it('sends one request for two quick taps', () => {
    renderScreen();
    fireEvent.changeText(codeField(), '0427');
    const button = deliveredButton();
    fireEvent.press(button);
    fireEvent.press(button);

    expect(mockDeliver).toHaveBeenCalledTimes(1);
  });

  it('can send again after a refusal', () => {
    renderScreen();
    deliverAndFail('0000', refusal(400, 'DELIVERY_CODE_INVALID'));
    fireEvent.changeText(codeField(), '0427');
    fireEvent.press(deliveredButton());

    expect(mockDeliver).toHaveBeenCalledTimes(2);
    expect(mockDeliver.mock.calls[1]?.[0]).toMatchObject({ deliveryCode: '0427' });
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

/*
 * Only a wrong code leaves the order as the screen knows it. Anything else may
 * mean the order moved on (closed by support, unassigned), so it reloads: an
 * answer of "no order" then takes the driver back to the list.
 */
describe('reloading the order after a refusal', () => {
  it.each([
    ['a wrong code', refusal(400, 'DELIVERY_CODE_INVALID'), 0],
    ['a locked order', refusal(403, 'DELIVERY_LOCKED'), 1],
    ['the order moved on (409)', refusal(409, 'INVALID_STATUS_TRANSITION'), 1],
    ['not this driver (403)', refusal(403, 'ACCESS_DENIED'), 1],
    ['a server error (500)', refusal(500), 1],
    ['no connection', { message: 'Network Error' }, 1],
  ])('%s', (_label, error, reloads) => {
    renderScreen();
    deliverAndFail('0000', error);

    expect(mockRefetch).toHaveBeenCalledTimes(reloads);
  });
});

describe('the order closed elsewhere', () => {
  const seededRoute = {
    ...route,
    params: { orderId: 'driver-order-1', order: makeOutForDeliveryOrder() },
  } as unknown as DriverActiveOrderRouteProp;

  const expectLeftForTheList = () =>
    expect(mockDispatch.mock.calls[0]?.[0]).toMatchObject({
      type: 'RESET',
      payload: { routes: [{ name: 'DriverOrdersList' }] },
    });

  // The route param seeds the first paint; it must not outlive the server's "no".
  it('leaves for the list when the query answers null, stale route order or not', () => {
    mockState.order = null;
    renderScreen(seededRoute);

    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expectLeftForTheList();
    expect(screen.queryByTestId('delivery-code-field')).toBeNull();
  });

  it('leaves when the answer arrives while the screen is open', () => {
    const view = renderScreen(seededRoute);
    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
    expect(mockDispatch).not.toHaveBeenCalled();

    mockState.order = null;
    view.rerender(screenWith(seededRoute));

    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expectLeftForTheList();
  });

  // A null still being re-checked is not an answer yet: an accepted order
  // arriving behind a stale cached null must not throw the driver out.
  it('stays on the route order while a cached null is being re-checked', () => {
    mockState.order = null;
    mockState.isFetching = true;
    renderScreen(seededRoute);

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
  });

  it('keeps the route order while the query has not answered', () => {
    mockState.order = undefined;
    renderScreen(seededRoute);

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
  });

  it('with neither, offers the way back instead of a blank screen', () => {
    mockState.order = undefined;
    renderScreen();

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(screen.getByText(en.driver.noLongerAssigned)).toBeTruthy();
  });

  // Delivering empties the active order too; the screen leaves once, not twice.
  it('leaves once when the driver delivered it himself', () => {
    const view = renderScreen();
    fireEvent.changeText(codeField(), '0427');
    fireEvent.press(deliveredButton());
    act(() => mockDeliver.mock.calls[0]?.[1].onSuccess?.());
    mockState.order = null;
    view.rerender(screenWith());

    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });
});

describe('a locked order', () => {
  const locked = () => makeOutForDeliveryOrder({ pickupLocked: true });

  it('shows the locked message instead of the field and the button', () => {
    mockState.order = locked();
    renderScreen();

    expect(screen.getByTestId('delivery-code-locked')).toBeTruthy();
    expect(screen.getByText(en.driver.deliveryLocked)).toBeTruthy();
    expect(screen.queryByTestId('delivery-code-field')).toBeNull();
    expect(screen.queryByLabelText(en.driver.a11yMarkDelivered)).toBeNull();
  });

  it('stays locked after a remount: the server flag decides, not this visit', () => {
    mockState.order = locked();
    renderScreen().unmount();
    renderScreen();

    expect(screen.getByTestId('delivery-code-locked')).toBeTruthy();
    expect(screen.queryByTestId('delivery-code-field')).toBeNull();
  });

  it('keeps "Can\'t complete delivery": the one way out left at the door', () => {
    mockState.order = locked();
    renderScreen();

    expect(screen.getAllByLabelText(en.driver.cantCompleteDelivery).length).toBeGreaterThan(0);
  });

  it.each([false, undefined])('pickupLocked %p keeps the field', pickupLocked => {
    mockState.order = makeOutForDeliveryOrder(pickupLocked === undefined ? {} : { pickupLocked });
    renderScreen();

    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
    expect(screen.queryByTestId('delivery-code-locked')).toBeNull();
  });

  // Not the delivery leg: the driver has nothing to type yet.
  it('says nothing before pickup', () => {
    mockState.order = makeOutForDeliveryOrder({
      status: OrderStatus.DRIVER_ASSIGNED,
      pickupLocked: true,
    });
    renderScreen();

    expect(screen.queryByTestId('delivery-code-locked')).toBeNull();
    expect(screen.getByLabelText(en.driver.a11yConfirmPickup)).toBeTruthy();
  });

  // The refusal that locks leaves no error behind: once support unlocks the
  // order, the field comes back clean and ready for the right code.
  it('comes back clean after support unlocks it', () => {
    const view = renderScreen();
    deliverAndFail('0000', refusal(403, 'DELIVERY_LOCKED'));
    expect(screen.getByText(en.driver.deliveryLocked)).toBeTruthy();

    mockState.order = locked();
    view.rerender(screenWith());
    expect(screen.getByTestId('delivery-code-locked')).toBeTruthy();

    mockState.order = makeOutForDeliveryOrder({ pickupLocked: false });
    view.rerender(screenWith());
    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
    expect(screen.queryByText(en.driver.deliveryLocked)).toBeNull();
  });

  it.each([
    ['fr', fr],
    ['ar', ar],
  ] as const)('reads in %s', async (locale, bundle) => {
    await i18next.changeLanguage(locale);
    mockState.order = locked();
    renderScreen();

    expect(screen.getByText(bundle.driver.deliveryLocked)).toBeTruthy();
  });
});

/*
 * What can be checked without a device: the screen sits in the repo's keyboard
 * pattern (AuthHeroLayout: under edge-to-edge the window no longer resizes, so
 * adjustResize alone leaves a field under the keyboard), offset by the header
 * above it, which the view's own frame does not count. Whether the footer truly
 * clears the keyboard is a device check.
 */
describe('the keyboard', () => {
  let keyboardHandlers: Record<string, Array<() => void>> = {};
  const showEvent = () => (Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow');
  const hideEvent = () => (Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide');
  const fireKeyboard = (shown: boolean) => {
    const event = shown ? showEvent() : hideEvent();
    act(() => keyboardHandlers[event]?.forEach(handler => handler()));
  };

  beforeEach(() => {
    keyboardHandlers = {};
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      handler: () => void,
    ) => {
      (keyboardHandlers[event] ??= []).push(handler);
      return { remove: jest.fn() };
    }) as never);
  });

  afterEach(() => jest.restoreAllMocks());

  const avoidingView = () => screen.UNSAFE_getByType(KeyboardAvoidingView);

  it('lifts the screen with the behaviour of the platform', () => {
    renderScreen();

    expect(avoidingView().props['behavior']).toBe(Platform.OS === 'ios' ? 'padding' : 'height');
  });

  it('holds the field and the button inside the view that lifts', () => {
    renderScreen();

    expect(within(avoidingView()).getByTestId('delivery-code-field')).toBeTruthy();
    expect(within(avoidingView()).getByLabelText(en.driver.a11yMarkDelivered)).toBeTruthy();
  });

  // The keyboard is measured from the window, the view's frame from its parent:
  // without the header's height the footer would stay that far under the keyboard.
  it('offsets the lift by what sits above the screen, once it is measured', () => {
    jest
      .spyOn(View.prototype as unknown as { measureInWindow: () => void }, 'measureInWindow')
      .mockImplementation(((callback: (x: number, y: number) => void) => callback(0, 88)) as never);
    renderScreen();
    expect(avoidingView().props['keyboardVerticalOffset']).toBe(0);

    fireEvent(screen.getByTestId('driver-active-root'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 700 } },
    });

    expect(avoidingView().props['keyboardVerticalOffset']).toBe(88);
  });

  // Taps on the button must not be spent on closing the keyboard.
  it('lets a tap through while the keyboard is up', () => {
    renderScreen();

    expect(screen.UNSAFE_getByType(ScrollView).props['keyboardShouldPersistTaps']).toBe('handled');
  });

  // A small phone at a large font: the footer has to fit above the keyboard.
  it('folds the hint and "Can\'t complete delivery" away while typing, and brings them back', () => {
    renderScreen();
    expect(screen.getByText(en.driver.deliveryCodeHint)).toBeTruthy();
    expect(screen.queryAllByLabelText(en.driver.cantCompleteDelivery)).not.toHaveLength(0);

    fireKeyboard(true);
    expect(screen.queryByText(en.driver.deliveryCodeHint)).toBeNull();
    expect(screen.queryAllByLabelText(en.driver.cantCompleteDelivery)).toHaveLength(0);
    expect(codeField()).toBeTruthy();
    expect(deliveredButton()).toBeTruthy();

    fireKeyboard(false);
    expect(screen.getByText(en.driver.deliveryCodeHint)).toBeTruthy();
    expect(screen.queryAllByLabelText(en.driver.cantCompleteDelivery)).not.toHaveLength(0);
  });

  it('keeps "Unassign" before pickup: no field, nothing to fold', () => {
    mockState.order = makeOutForDeliveryOrder({ status: OrderStatus.DRIVER_ASSIGNED });
    renderScreen();

    fireKeyboard(true);

    expect(screen.getByLabelText(en.driver.a11yUnassign)).toBeTruthy();
  });
});

/*
 * The removed cash sheet told the driver of an online-paid order that nothing is
 * collected. The money card says it now: a word in place of the figure.
 */
describe('what the driver collects at the door', () => {
  const instruction = {
    payMerchant: 8.1,
    collectFromCustomer: 12.5,
    driverKeeps: 1.6,
    frozenAt: '2026-11-04T10:00:00.000Z',
  };

  it.each([
    ['paid by method', { paymentDetails: { method: 'online', amount: 12.5 } }],
    [
      'paid through the gateway',
      { paymentControl: { controlledBy: 'TFTW', collector: 'PAYMENT_GATEWAY' } },
    ],
  ] as const)('an online order, %s: nothing, in words', (_label, payment) => {
    mockState.order = makeOutForDeliveryOrder({
      driverInstruction: { ...instruction, collectFromCustomer: 0 },
      ...payment,
    } as never);
    renderScreen();

    expect(screen.getByText(en.driver.paidOnline)).toBeTruthy();
  });

  it('a cash order: the amount, and no "paid online"', () => {
    mockState.order = makeOutForDeliveryOrder({
      driverInstruction: instruction,
      paymentDetails: { method: 'cash', amount: 12.5 },
      paymentControl: { controlledBy: 'TFTW', collector: 'DRIVER' },
    });
    renderScreen();

    expect(screen.queryByText(en.driver.paidOnline)).toBeNull();
    expect(screen.getByText(/^12\.500 /u)).toBeTruthy();
  });
});

describe('after pickup', () => {
  it('keeps "Can\'t complete delivery" beside the code', () => {
    renderScreen();

    expect(screen.getByTestId('delivery-code-field')).toBeTruthy();
    expect(screen.getAllByLabelText(en.driver.cantCompleteDelivery).length).toBeGreaterThan(0);
  });

  it('never shows a cash field', () => {
    renderScreen();

    expect(screen.queryByText('Cash received')).toBeNull();
    expect(screen.queryByDisplayValue(/\./)).toBeNull();
  });
});
