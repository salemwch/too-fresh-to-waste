/**
 * The active order's two ways to say something went wrong, and what the
 * driver reads about the store before pickup.
 *
 * - "Report a problem" (DriverReportSheet) keeps the order: offered while the
 *   driver holds it, before and after pickup.
 * - "Can't complete delivery" (ReportProblemSheet) fails it: after pickup only.
 *   It was labelled "Report a problem" and cancelled the order.
 * - Before pickup: the store's name and "You'll pay the store about x TND".
 *   After pickup the money card holds the final figures, so neither shows.
 */

import { OrderStatus } from '@foodwaste/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { makeAssignedOrder, makeOutForDeliveryOrder } from '@/test-utils/fixtures/driver';

import DriverActiveOrderScreen from '../DriverActiveOrderScreen';

import type {
  DriverActiveOrderNavigationProp,
  DriverActiveOrderRouteProp,
} from '@/navigation/types';

jest.mock('react-native-maps', () => {
  const { View: MapStub } = jest.requireActual('react-native');
  return { __esModule: true, default: MapStub, Marker: MapStub, PROVIDER_GOOGLE: 'google' };
});

const mockToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showSuccessToast: (...args: unknown[]) => mockToast(...args),
}));

type MutateOptions = { onSuccess?: () => void; onError?: (error: unknown) => void };
const mockSendReport = jest.fn<void, [unknown, MutateOptions]>();
const mockFail = jest.fn<void, [unknown, MutateOptions]>();
const mockReset = jest.fn();
const mockState = {
  order: undefined as ReturnType<typeof makeAssignedOrder> | undefined,
};

jest.mock('../../hooks/useDriverOrders', () => ({
  useActiveOrder: () => ({
    data: mockState.order,
    isLoading: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
  useMarkPickedUp: () => ({ mutate: jest.fn(), isPending: false }),
  useMarkDelivered: () => ({ mutate: jest.fn(), isPending: false }),
  useUnassignOrder: () => ({ mutate: jest.fn(), isPending: false }),
  useFailDelivery: () => ({
    mutate: (vars: unknown, options: MutateOptions) => mockFail(vars, options),
    isPending: false,
  }),
  useSendDriverReport: () => ({
    mutate: (vars: unknown, options: MutateOptions) => mockSendReport(vars, options),
    isPending: false,
    reset: mockReset,
  }),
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

const d = en.driver;
const LOCKED = { payStore: 9, settlement: 1, locked: true };
const reportAction = () => screen.queryByTestId('driver-report-action');
const failAction = () => screen.queryByTestId('driver-fail-action');

beforeEach(() => {
  mockSendReport.mockReset();
  mockFail.mockReset();
  mockToast.mockReset();
  mockDispatch.mockReset();
  mockState.order = makeAssignedOrder();
});

describe('"Report a problem", by order status', () => {
  const held = new Set<string>([OrderStatus.DRIVER_ASSIGNED, OrderStatus.OUT_FOR_DELIVERY]);

  it.each(Object.values(OrderStatus))('%s', status => {
    mockState.order = makeAssignedOrder({ status } as never);
    renderScreen();

    expect(reportAction() !== null).toBe(held.has(status));
  });
});

describe('"Can\'t complete delivery", by order status', () => {
  it.each(Object.values(OrderStatus))('%s', status => {
    mockState.order = makeAssignedOrder({ status } as never);
    renderScreen();

    const collected = status === OrderStatus.OUT_FOR_DELIVERY;
    expect(failAction() !== null).toBe(collected);
    expect(screen.queryByText(d.cantCompleteDelivery) !== null).toBe(collected);
  });
});

describe('the two sheets', () => {
  it('"Report a problem" opens the report that keeps the order', () => {
    mockState.order = makeOutForDeliveryOrder();
    renderScreen();

    fireEvent.press(screen.getByText(d.reportProblem));

    expect(screen.getByText(d.reportIssueTitle)).toBeTruthy();
    expect(screen.queryByText(d.reportProblemTitle)).toBeNull();
  });

  it('"Can\'t complete delivery" opens the failure sheet', () => {
    mockState.order = makeOutForDeliveryOrder();
    renderScreen();

    fireEvent.press(screen.getByText(d.cantCompleteDelivery));

    expect(screen.getByText(d.reportProblemTitle)).toBeTruthy();
    expect(screen.queryByText(d.reportIssueTitle)).toBeNull();
  });

  it.each([
    ['before pickup', makeAssignedOrder()],
    ['after pickup', makeOutForDeliveryOrder()],
  ])('a report sent %s: says so, closes, and the order stays', (_label, order) => {
    mockState.order = order;
    renderScreen();

    fireEvent.press(screen.getByText(d.reportProblem));
    fireEvent.press(screen.getByText(d.reportReasonSTORE_CLOSED));
    fireEvent.press(screen.getByTestId('driver-report-send'));
    expect(mockSendReport).toHaveBeenCalledTimes(1);
    expect(mockSendReport.mock.calls[0]?.[0]).toEqual({
      orderId: 'driver-order-1',
      clientReportId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      reason: 'STORE_CLOSED',
    });
    act(() => mockSendReport.mock.calls[0]?.[1].onSuccess?.());

    expect(mockToast).toHaveBeenCalledWith(d.reportSentTitle, d.reportSentBody);
    expect(screen.queryByText(d.reportIssueTitle)).toBeNull();
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockFail).not.toHaveBeenCalled();
    expect(screen.getByTestId('driver-active-root')).toBeTruthy();
  });

  it('a failure sent leaves for the list', () => {
    mockState.order = makeOutForDeliveryOrder();
    renderScreen();

    fireEvent.press(screen.getByText(d.cantCompleteDelivery));
    fireEvent.press(screen.getByText(d.reasonCUSTOMER_REFUSED));
    fireEvent.press(screen.getByText(d.sendReport));
    expect(mockFail).toHaveBeenCalledTimes(1);
    act(() => mockFail.mock.calls[0]?.[1].onSuccess?.());

    expect(mockSendReport).not.toHaveBeenCalled();
    expect(mockDispatch).toHaveBeenCalledTimes(1);
  });
});

describe('the store before pickup', () => {
  it('names the store and shows the locked figure', () => {
    mockState.order = makeAssignedOrder({ storePay: LOCKED });
    renderScreen();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    expect(screen.getByText(`9.000 ${en.common.currency}`)).toBeTruthy();
    expect(
      screen.getByText(
        d.storePayPartSettles
          .replace('{{amount}}', '1.000')
          .replace('{{currency}}', en.common.currency),
      ),
    ).toBeTruthy();
  });

  it.each([
    ['absent', {}],
    ['NaN', { storePay: { payStore: Number.NaN, settlement: 1, locked: true } }],
  ])('store pay %s: the name, no block', (_label, overrides) => {
    mockState.order = makeAssignedOrder(overrides);
    renderScreen();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    expect(screen.queryByTestId('store-payment')).toBeNull();
  });

  it('a blank store name: no name row, the pickup card still shows the city', () => {
    mockState.order = makeAssignedOrder({ establishmentId: { _id: 'establishment-1', name: ' ' } });
    renderScreen();

    expect(screen.queryByText(d.establishment)).toBeNull();
    expect(screen.getByText(d.pickupLocation)).toBeTruthy();
    expect(screen.getByText(d.city)).toBeTruthy();
  });

  it('after pickup neither shows: the money card has the final figures', () => {
    mockState.order = makeOutForDeliveryOrder({
      storePay: LOCKED,
      paymentControl: { controlledBy: 'TFTW', collector: 'DRIVER' },
      driverInstruction: {
        payMerchant: 5,
        collectFromCustomer: 14,
        driverKeeps: 3.2,
        frozenAt: '2026-09-24T10:00:00.000Z',
      },
    });
    renderScreen();

    expect(screen.queryByTestId('store-payment')).toBeNull();
    expect(screen.queryByText('Boulangerie du Lac')).toBeNull();
    expect(screen.getByText(d.payMerchant)).toBeTruthy();
  });
});
