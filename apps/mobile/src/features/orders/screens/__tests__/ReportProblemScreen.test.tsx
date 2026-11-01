/**
 * The report screen: every state it can be in, every rule its submit button
 * follows, and every way sending can fail.
 *
 * Expected copy is read from en.json and the expected rules are written out
 * (photo for the two food reasons, text for "other"), so neither a missing
 * translation nor a drifted rule can pass. Only Date is faked: React Query
 * runs on real timers.
 */

import {
  ORDER_ISSUE_DESCRIPTION_MAX,
  ORDER_ISSUE_ERROR_CODES,
  ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
  OrderIssueReason,
  OrderIssueStatus,
  OrderStatus,
  PaymentStatus,
} from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { recordServerTime, resetServerClock } from '@/services/serverClock';

import { orderDetailQueryKey, orderIssueQueryKey } from '../../utils/orderQueryKeys';
import { ReportProblemScreen } from '../ReportProblemScreen';

import type { Order } from '../../types/order.types';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

// The screen's clock re-reads on focus; there is no navigator in this suite.
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: () => undefined,
}));

const mockGetOrderById = jest.fn();
const mockGetIssue = jest.fn();
const mockReportIssue = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
    getIssue: (...args: unknown[]) => mockGetIssue(...args),
    reportIssue: (...args: unknown[]) => mockReportIssue(...args),
  },
}));

// Picker failures are logged; the log is not what this suite checks.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const mockLaunchCamera = jest.fn();
const mockLaunchImageLibrary = jest.fn();
jest.mock('react-native-image-picker', () => ({
  launchCamera: (...args: unknown[]) => mockLaunchCamera(...args),
  launchImageLibrary: (...args: unknown[]) => mockLaunchImageLibrary(...args),
}));

const NOW = new Date('2026-10-21T12:00:00.000Z').getTime();
const MIN = 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

/** Picked up an hour ago: the four received-bag reasons are open. */
const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-4821',
    status: OrderStatus.PICKED_UP,
    paymentStatus: PaymentStatus.PENDING,
    paymentProvider: 'cash',
    deliveryMode: 'pickup',
    pickedUpAt: iso(NOW - 60 * MIN),
    expiresAt: iso(NOW - 30 * MIN),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: '',
      qrCode: '',
    },
    ...overrides,
  }) as Order;

const PHOTO_ASSET = {
  uri: 'file:///cache/photo.jpg',
  type: 'image/jpeg',
  fileName: 'photo.jpg',
  fileSize: 120_000,
};

const mockGoBack = jest.fn();
let queryClient: QueryClient;

const renderScreen = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ReportProblemScreen
          {...({
            navigation: { goBack: mockGoBack },
            route: {
              key: 'ReportProblem-1',
              name: 'ReportProblem',
              params: { orderId: 'order-1' },
            },
          } as unknown as React.ComponentProps<typeof ReportProblemScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );

const renderForm = async (order: Order = makeOrder()) => {
  mockGetOrderById.mockResolvedValue(order);
  renderScreen();
  await screen.findByTestId('report-problem-form');
};

const submitButton = () => screen.getByTestId('order-issue-submit');
const isDisabled = () =>
  (submitButton().props as { accessibilityState?: { disabled?: boolean } }).accessibilityState
    ?.disabled === true;

const choose = (reason: OrderIssueReason) =>
  fireEvent.press(screen.getByTestId(`order-issue-reason-${reason}`));

const addPhotoFromCamera = async (asset: object = PHOTO_ASSET) => {
  mockLaunchCamera.mockResolvedValue({ assets: [asset] });
  await act(async () => {
    fireEvent.press(screen.getByTestId('order-issue-take-photo'));
  });
};

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'queueMicrotask',
      'nextTick',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'hrtime',
      'performance',
    ],
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
  mockGetIssue.mockReset().mockResolvedValue(null);
  mockReportIssue.mockReset();
  mockLaunchCamera.mockReset();
  mockLaunchImageLibrary.mockReset();
  mockGoBack.mockReset();
});

afterEach(() => {
  queryClient.clear();
  jest.useRealTimers();
});

// ---------------------------------------------------------------------------
// Screen states
// ---------------------------------------------------------------------------

describe('screen states', () => {
  it('shows a loading state while the order loads', () => {
    mockGetOrderById.mockReturnValue(new Promise(() => undefined));
    renderScreen();
    // Unseen for its first 300 ms (useSkeletonReveal): a cache hit shows no skeleton at all.
    expect(
      screen.getByTestId('report-problem-loading', { includeHiddenElements: true }),
    ).toHaveStyle({ opacity: 0 });
    expect(screen.queryByTestId('report-problem-form')).toBeNull();
  });

  it('shows a translated error with retry and a way back when the order fails to load', async () => {
    mockGetOrderById.mockRejectedValueOnce(new Error('Network Error'));
    renderScreen();
    await screen.findByTestId('report-problem-load-error');
    expect(screen.getByText(en.orderIssue.loadErrorTitle)).toBeTruthy();
    expect(screen.queryByText('Network Error')).toBeNull();

    fireEvent.press(screen.getByText(en.common.goBack));
    expect(mockGoBack).toHaveBeenCalledTimes(1);

    mockGetOrderById.mockResolvedValueOnce(makeOrder());
    fireEvent.press(screen.getByText(en.common.retry));
    await screen.findByTestId('report-problem-form');
  });

  it.each([
    ['a cancelled order', makeOrder({ status: OrderStatus.CANCELLED })],
    ['a pickup older than 24 hours', makeOrder({ pickedUpAt: iso(NOW - 24 * 60 * MIN) })],
    [
      'an order still in delivery',
      makeOrder({ status: OrderStatus.OUT_FOR_DELIVERY, deliveryMode: 'delivery' }),
    ],
  ])('explains that %s can no longer be reported, without asking the server', async (_l, order) => {
    mockGetOrderById.mockResolvedValue(order);
    renderScreen();
    await screen.findByTestId('report-problem-unavailable');
    expect(screen.getByText(en.orderIssue.unavailableTitle)).toBeTruthy();
    expect(mockGetIssue).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText(en.orderIssue.backToOrder));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  it('says "already reported" instead of showing the form when a report exists', async () => {
    mockGetIssue.mockResolvedValue({
      reason: OrderIssueReason.OTHER,
      status: OrderIssueStatus.IN_REVIEW,
      createdAt: iso(NOW - MIN),
    });
    mockGetOrderById.mockResolvedValue(makeOrder());
    renderScreen();
    await screen.findByTestId('report-problem-already-reported');
    expect(screen.queryByTestId('report-problem-form')).toBeNull();
  });

  it('keeps the form usable when the report lookup fails, and says so', async () => {
    mockGetIssue.mockRejectedValue(new Error('offline'));
    await renderForm();
    expect(screen.getByTestId('report-problem-lookup-failed')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Reasons
// ---------------------------------------------------------------------------

describe('reasons', () => {
  it('lists the four received-bag reasons for a collected order, in order', async () => {
    await renderForm();
    for (const reason of [
      OrderIssueReason.NOT_AS_DESCRIBED,
      OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      OrderIssueReason.FOOD_SAFETY,
      OrderIssueReason.OTHER,
    ]) {
      expect(screen.getByTestId(`order-issue-reason-${reason}`)).toBeTruthy();
      expect(screen.getByText(en.orderIssue.reasons[reason].label)).toBeTruthy();
      expect(screen.getByText(en.orderIssue.reasons[reason].hint)).toBeTruthy();
    }
    expect(screen.queryByTestId('order-issue-reason-shop_closed')).toBeNull();
  });

  it('lists "shop closed" and "other" for an expired order', async () => {
    await renderForm(makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - MIN) }));
    expect(screen.getByTestId('order-issue-reason-shop_closed')).toBeTruthy();
    expect(screen.getByTestId('order-issue-reason-other')).toBeTruthy();
    expect(screen.queryByTestId('order-issue-reason-food_safety')).toBeNull();
  });

  it('announces the cards as radios and marks only the chosen one checked', async () => {
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    const chosen = screen.getByTestId('order-issue-reason-wrong_or_missing_items');
    const other = screen.getByTestId('order-issue-reason-other');
    expect(chosen.props['accessibilityRole']).toBe('radio');
    expect(chosen.props['accessibilityState']).toEqual(expect.objectContaining({ checked: true }));
    expect(other.props['accessibilityState']).toEqual(expect.objectContaining({ checked: false }));
  });
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('validation', () => {
  it('keeps submit disabled until a reason is chosen, and says why', async () => {
    await renderForm();
    expect(isDisabled()).toBe(true);
    expect(screen.getByText(en.orderIssue.gap.reason)).toBeTruthy();

    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    expect(isDisabled()).toBe(false);
    expect(screen.queryByTestId('order-issue-gap')).toBeNull();
  });

  it.each([OrderIssueReason.NOT_AS_DESCRIBED, OrderIssueReason.FOOD_SAFETY])(
    '%s needs a photo, marked required with the reason why',
    async reason => {
      await renderForm();
      choose(reason);
      expect(screen.getByText(en.orderIssue.photoRequired)).toBeTruthy();
      expect(screen.getByText(en.orderIssue.photoRequiredHint)).toBeTruthy();
      expect(isDisabled()).toBe(true);
      expect(screen.getByText(en.orderIssue.gap.photo)).toBeTruthy();

      await addPhotoFromCamera();
      expect(screen.getByTestId('order-issue-photo-preview')).toBeTruthy();
      expect(isDisabled()).toBe(false);

      fireEvent.press(screen.getByTestId('order-issue-photo-remove'));
      expect(screen.queryByTestId('order-issue-photo-preview')).toBeNull();
      expect(isDisabled()).toBe(true);
    },
  );

  it.each([OrderIssueReason.WRONG_OR_MISSING_ITEMS, OrderIssueReason.OTHER])(
    '%s marks the photo optional',
    async reason => {
      await renderForm();
      choose(reason);
      expect(screen.getByText(en.orderIssue.photoOptional)).toBeTruthy();
      expect(screen.queryByText(en.orderIssue.photoRequired)).toBeNull();
    },
  );

  it('"other" needs at least 10 characters, ignoring surrounding spaces', async () => {
    await renderForm();
    choose(OrderIssueReason.OTHER);
    expect(screen.getByText(en.orderIssue.descriptionLabelRequired)).toBeTruthy();
    expect(isDisabled()).toBe(true);

    fireEvent.changeText(screen.getByTestId('order-issue-description'), '   123456789   ');
    expect(isDisabled()).toBe(true);
    expect(screen.getByText('Write at least 10 characters to continue.')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('order-issue-description'), '1234567890');
    expect(isDisabled()).toBe(false);
  });

  it('caps the text at 1000 characters and shows the count', async () => {
    await renderForm();
    const input = screen.getByTestId('order-issue-description');
    expect(input.props['maxLength']).toBe(ORDER_ISSUE_DESCRIPTION_MAX);
    expect(screen.getByText('0 / 1000')).toBeTruthy();
    fireEvent.changeText(input, 'abc');
    expect(screen.getByText('3 / 1000')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Photo picking
// ---------------------------------------------------------------------------

describe('photo picking', () => {
  it('asks the camera for one shrunken photo, without base64', async () => {
    await renderForm();
    await addPhotoFromCamera();
    expect(mockLaunchCamera).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: 'photo',
        maxWidth: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
        maxHeight: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
        quality: 0.8,
        includeBase64: false,
      }),
    );
  });

  it('asks the gallery for a single shrunken photo', async () => {
    await renderForm();
    mockLaunchImageLibrary.mockResolvedValue({ assets: [PHOTO_ASSET] });
    await act(async () => {
      fireEvent.press(screen.getByTestId('order-issue-choose-photo'));
    });
    // The gallery is where 12-48 MP originals come from: the native side only
    // shrinks them when these limits are passed
    expect(mockLaunchImageLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaType: 'photo',
        maxWidth: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
        maxHeight: ORDER_ISSUE_PHOTO_MAX_EDGE_PX,
        quality: 0.8,
        selectionLimit: 1,
        includeBase64: false,
      }),
    );
    expect(screen.getByTestId('order-issue-photo-preview')).toBeTruthy();
  });

  it('explains a gallery photo the phone could not shrink', async () => {
    // A failed native resize answers errorCode 'others', never the full-size original
    await renderForm();
    mockLaunchImageLibrary.mockResolvedValue({
      errorCode: 'others',
      errorMessage: 'Could not resize image: java.io.IOException: Could not decode image',
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('order-issue-choose-photo'));
    });
    expect(screen.getByTestId('order-issue-photo-problem').props['children']).toBe(
      en.orderIssue.photoErrors.others,
    );
    expect(screen.queryByText(/Could not resize image/)).toBeNull();
    expect(screen.queryByTestId('order-issue-photo-preview')).toBeNull();
  });

  it('does nothing when the user backs out of the camera', async () => {
    await renderForm();
    mockLaunchCamera.mockResolvedValue({ didCancel: true });
    await act(async () => {
      fireEvent.press(screen.getByTestId('order-issue-take-photo'));
    });
    expect(screen.queryByTestId('order-issue-photo-preview')).toBeNull();
    expect(screen.queryByTestId('order-issue-photo-problem')).toBeNull();
  });

  it.each([
    [
      'camera_unavailable',
      { errorCode: 'camera_unavailable' },
      en.orderIssue.photoErrors.camera_unavailable,
    ],
    ['permission', { errorCode: 'permission' }, en.orderIssue.photoErrors.permission],
    [
      'others',
      { errorCode: 'others', errorMessage: 'native text' },
      en.orderIssue.photoErrors.others,
    ],
    [
      'a HEIC file',
      { assets: [{ ...PHOTO_ASSET, type: 'image/heic' }] },
      en.orderIssue.photoErrors.type,
    ],
    [
      'a 9 MB file',
      { assets: [{ ...PHOTO_ASSET, fileSize: 9 * 1024 * 1024 }] },
      en.orderIssue.photoErrors.size,
    ],
  ])('explains %s in plain words', async (_label, response, message) => {
    await renderForm();
    mockLaunchCamera.mockResolvedValue(response);
    await act(async () => {
      fireEvent.press(screen.getByTestId('order-issue-take-photo'));
    });
    expect(screen.getByTestId('order-issue-photo-problem').props['children']).toBe(message);
    expect(screen.queryByText('native text')).toBeNull();
    expect(screen.queryByTestId('order-issue-photo-preview')).toBeNull();
  });

  it('explains a picker that throws', async () => {
    await renderForm();
    mockLaunchCamera.mockRejectedValue(new Error('activity gone'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('order-issue-take-photo'));
    });
    expect(screen.getByText(en.orderIssue.photoErrors.others)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

describe('sending', () => {
  it('sends reason, trimmed text and photo, then thanks the user and seeds the lookup', async () => {
    const created = {
      id: 'issue-1',
      reason: OrderIssueReason.FOOD_SAFETY,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW),
    };
    mockReportIssue.mockResolvedValue(created);
    await renderForm();
    choose(OrderIssueReason.FOOD_SAFETY);
    fireEvent.changeText(screen.getByTestId('order-issue-description'), '  Mouldy bread  ');
    await addPhotoFromCamera();

    await act(async () => {
      fireEvent.press(submitButton());
    });

    expect(mockReportIssue).toHaveBeenCalledWith('order-1', {
      reason: OrderIssueReason.FOOD_SAFETY,
      description: 'Mouldy bread',
      photo: { uri: PHOTO_ASSET.uri, type: 'image/jpeg', fileName: 'photo.jpg' },
    });
    await screen.findByTestId('report-problem-success');
    expect(screen.getByText(en.orderIssue.successTitle)).toBeTruthy();
    expect(queryClient.getQueryData(orderIssueQueryKey('order-1'))).toEqual({
      reason: created.reason,
      status: created.status,
      createdAt: created.createdAt,
    });

    fireEvent.press(screen.getByText(en.orderIssue.backToOrder));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  it('sends a shop-closed report with no text and no photo fields at all', async () => {
    mockReportIssue.mockResolvedValue({
      id: 'issue-2',
      reason: OrderIssueReason.SHOP_CLOSED,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW),
    });
    await renderForm(makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - MIN) }));
    choose(OrderIssueReason.SHOP_CLOSED);
    fireEvent.changeText(screen.getByTestId('order-issue-description'), '    ');

    await act(async () => {
      fireEvent.press(submitButton());
    });

    expect(mockReportIssue).toHaveBeenCalledWith('order-1', {
      reason: OrderIssueReason.SHOP_CLOSED,
    });
  });

  const MESSAGES: Record<string, string> = {
    ...en.orderIssue.errors,
    ORDER_ISSUE_DESCRIPTION_REQUIRED: 'Please describe the problem in at least 10 characters.',
  };

  /** These two close the form; their message becomes the closed state's body. */
  const CLOSING = ['ORDER_ISSUE_WINDOW_CLOSED', 'ORDER_ISSUE_NOT_ELIGIBLE'];

  it.each(CLOSING)('closes the form on %s and explains it in the app wording', async code => {
    mockReportIssue.mockRejectedValue(Object.assign(new Error('server wording'), { code }));
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

    await act(async () => {
      fireEvent.press(submitButton());
    });

    await screen.findByTestId('report-problem-unavailable');
    expect(screen.getByText(MESSAGES[code] as string)).toBeTruthy();
    expect(screen.queryByText(en.orderIssue.unavailableBody)).toBeNull();
    expect(screen.queryByText('server wording')).toBeNull();
  });

  it.each([...ORDER_ISSUE_ERROR_CODES.filter(code => !CLOSING.includes(code)), undefined])(
    'shows the translated message for %s, never the server text',
    async code => {
      mockReportIssue.mockRejectedValue(
        Object.assign(new Error('server wording'), code === undefined ? {} : { code }),
      );
      await renderForm();
      choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

      await act(async () => {
        fireEvent.press(submitButton());
      });

      const expected =
        code !== undefined && code in MESSAGES ? MESSAGES[code] : en.orderIssue.errors.generic;
      await waitFor(() =>
        expect(screen.getByTestId('report-problem-error-text').props['children']).toBe(expected),
      );
      expect(screen.queryByText('server wording')).toBeNull();
    },
  );

  it('says the report was not sent for lack of a connection, and retries', async () => {
    mockReportIssue
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout of 60000ms exceeded'), { isNetworkFailure: true }),
      )
      .mockResolvedValueOnce({
        id: 'issue-4',
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        status: OrderIssueStatus.OPEN,
        createdAt: iso(NOW),
      });
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });

    await waitFor(() =>
      expect(screen.getByTestId('report-problem-error-text').props['children']).toBe(
        en.orderIssue.errors.network,
      ),
    );
    expect(screen.queryByText('timeout of 60000ms exceeded')).toBeNull();
    expect(screen.getByText(en.common.tryAgain)).toBeTruthy();

    await act(async () => {
      fireEvent.press(submitButton());
    });
    await screen.findByTestId('report-problem-success');
  });

  it('retries with the same report from the same button', async () => {
    mockReportIssue.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({
      id: 'issue-3',
      reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW),
    });
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });
    await screen.findByTestId('report-problem-send-error');
    expect(screen.getByText(en.common.tryAgain)).toBeTruthy();

    await act(async () => {
      fireEvent.press(submitButton());
    });
    await screen.findByTestId('report-problem-success');
    expect(mockReportIssue).toHaveBeenCalledTimes(2);
    expect(mockReportIssue.mock.calls[1]).toEqual(mockReportIssue.mock.calls[0]);
  });

  it('turns into "already reported" when the server says so', async () => {
    mockReportIssue.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'ORDER_ISSUE_ALREADY_REPORTED' }),
    );
    await renderForm();
    mockGetIssue.mockResolvedValue({
      reason: OrderIssueReason.OTHER,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW - MIN),
    });
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });
    await screen.findByTestId('report-problem-already-reported');
  });

  it('reloads the order when the server says the window closed', async () => {
    mockReportIssue.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'ORDER_ISSUE_WINDOW_CLOSED' }),
    );
    await renderForm();
    mockGetOrderById.mockResolvedValue(makeOrder({ pickedUpAt: iso(NOW - 25 * 60 * MIN) }));
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });
    await screen.findByTestId('report-problem-unavailable');
    expect(mockGetOrderById).toHaveBeenCalledTimes(2);
  });

  it('closes the form when the server says the window closed, even if the phone clock disagrees', async () => {
    // The phone's clock is behind: by its reading the window is open. The
    // refetch brings back the same order, so only the server's answer closes it.
    mockReportIssue.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'ORDER_ISSUE_WINDOW_CLOSED' }),
    );
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });

    await screen.findByTestId('report-problem-unavailable');
    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId('report-problem-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('report-problem-form')).toBeNull();
  });

  it('after "not eligible", reopens on the order the server now has, and re-reads the report', async () => {
    // Chosen while the order was expired; meanwhile the shop marked it
    // collected, and a report was sent from another device.
    mockReportIssue.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'ORDER_ISSUE_NOT_ELIGIBLE' }),
    );
    await renderForm(makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - MIN) }));
    mockGetOrderById.mockResolvedValue(makeOrder({ status: OrderStatus.PICKED_UP }));
    mockGetIssue.mockResolvedValue({
      reason: OrderIssueReason.OTHER,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW),
    });
    choose(OrderIssueReason.SHOP_CLOSED);
    await act(async () => {
      fireEvent.press(submitButton());
    });

    await screen.findByTestId('report-problem-already-reported');
  });

  it('sends one report when the button is tapped twice in the same frame', async () => {
    mockReportIssue.mockReturnValue(new Promise(() => undefined));
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

    // Both taps land before React Query reports the request as pending, so
    // the button is still enabled for the second one.
    await act(async () => {
      fireEvent.press(submitButton());
      fireEvent.press(submitButton());
    });

    expect(mockReportIssue).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['PAYLOAD_TOO_LARGE', 413, 'photoTooLarge'],
    ['TOO_MANY_REQUESTS', 429, 'tooManyAttempts'],
    ['FILE_UPLOAD_FAILED', 500, 'uploadFailed'],
  ] as const)('explains %s in its own words and offers to try again', async (code, status, key) => {
    mockReportIssue.mockRejectedValue(
      Object.assign(new Error('server wording'), { code, httpStatus: status }),
    );
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

    await act(async () => {
      fireEvent.press(submitButton());
    });

    await waitFor(() =>
      expect(screen.getByTestId('report-problem-error-text').props['children']).toBe(
        en.orderIssue.errors[key],
      ),
    );
    expect(screen.getByText(en.common.tryAgain)).toBeTruthy();
    expect(isDisabled()).toBe(false);
  });

  it('cannot be sent twice while the first send is in flight', async () => {
    mockReportIssue.mockReturnValue(new Promise(() => undefined));
    await renderForm();
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    await act(async () => {
      fireEvent.press(submitButton());
    });
    await waitFor(() => expect(isDisabled()).toBe(true));
    await act(async () => {
      fireEvent.press(submitButton());
    });
    expect(mockReportIssue).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Time and a changing order
// ---------------------------------------------------------------------------

describe('a reason that stops being available', () => {
  it('is cleared when the order changes under the form, with a translated line saying so', async () => {
    await renderForm(makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - MIN) }));
    choose(OrderIssueReason.SHOP_CLOSED);
    expect(isDisabled()).toBe(false);

    // The shop marked it collected: "shop closed" is no longer a reason.
    act(() => {
      queryClient.setQueryData(orderDetailQueryKey('order-1'), makeOrder());
    });

    // React Query hands the new data to the screen on its next notify.
    await screen.findByTestId('order-issue-reason-dropped');
    expect(screen.getByText(en.orderIssue.reasonNoLongerAvailable)).toBeTruthy();
    expect(screen.queryByTestId('order-issue-reason-shop_closed')).toBeNull();
    expect(isDisabled()).toBe(true);
    expect(screen.getByText(en.orderIssue.gap.reason)).toBeTruthy();

    // Picking a reason that is open now clears the line.
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    expect(screen.queryByTestId('order-issue-reason-dropped')).toBeNull();
    expect(isDisabled()).toBe(false);
  });

  it('keeps a reason that is still available when the order refreshes', async () => {
    await renderForm(makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - MIN) }));
    choose(OrderIssueReason.OTHER);
    fireEvent.changeText(screen.getByTestId('order-issue-description'), 'Nobody answered the door');

    act(() => {
      queryClient.setQueryData(orderDetailQueryKey('order-1'), makeOrder());
    });

    // "Other" is open for a collected bag too: nothing to clear.
    await screen.findByTestId('order-issue-reason-food_safety');
    expect(screen.queryByTestId('order-issue-reason-dropped')).toBeNull();
    expect(isDisabled()).toBe(false);
  });

  it('closes the form when the 24 hours run out while it is open', async () => {
    // 50 ms of window left on a real timer; the clock is then moved past it.
    await renderForm(makeOrder({ pickedUpAt: iso(NOW - 24 * 60 * MIN + 50) }));
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

    jest.setSystemTime(NOW + 100);

    await screen.findByTestId('report-problem-unavailable');
    expect(mockReportIssue).not.toHaveBeenCalled();
  });

  it('sends when the server says the window is open, with the phone clock two hours ahead', async () => {
    // The server's time is NOW (from a response); the phone reads NOW + 2 h,
    // which by its own clock would be past the 24 hours. Sending must follow
    // the server, at render and again at the moment of sending.
    recordServerTime({ timestamp: iso(NOW) });
    try {
      jest.setSystemTime(NOW + 2 * 60 * MIN);
      mockReportIssue.mockResolvedValue({
        id: 'issue-1',
        reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
        status: OrderIssueStatus.OPEN,
        createdAt: iso(NOW),
      });
      await renderForm(makeOrder({ pickedUpAt: iso(NOW - 23 * 60 * MIN) }));
      choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);

      await act(async () => {
        fireEvent.press(submitButton());
      });

      expect(mockReportIssue).toHaveBeenCalledTimes(1);
    } finally {
      resetServerClock();
    }
  });

  it('never sends a reason the shared rule refuses at the moment of sending', async () => {
    // An hour left, so no timer fires during the test: the phone slept
    // through it, and the time is only re-read when "Send" is pressed.
    await renderForm(makeOrder({ pickedUpAt: iso(NOW - 23 * 60 * MIN) }));
    choose(OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    expect(isDisabled()).toBe(false);

    jest.setSystemTime(NOW + 2 * 60 * MIN);
    await act(async () => {
      fireEvent.press(submitButton());
    });

    expect(mockReportIssue).not.toHaveBeenCalled();
    await screen.findByTestId('report-problem-unavailable');
  });
});
