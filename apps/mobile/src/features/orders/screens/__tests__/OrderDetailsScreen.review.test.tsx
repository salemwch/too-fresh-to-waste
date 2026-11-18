/**
 * OrderDetails: what happens once the bag reaches the customer - "Rate your
 * bag", the one after-pickup sheet that opens by itself after a short pause,
 * the hand-off to Write Review, and the share card - across every order status
 * of both chains.
 *
 * A pickup order ends at PICKED_UP (or COMPLETED), a delivery order at
 * DELIVERED (CLAUDE.md, status chains). Both reached the customer, so both can
 * be reviewed and both open the sheet. The table is written out by hand, not
 * computed with the helper the screen uses, so a screen that drifts from the
 * rule fails here; and it is keyed by the whole enum, so a status added later
 * fails until someone decides whether it can be reviewed.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import { SOCIAL_POST_BOX_KEY } from '@/features/loyalty/hooks/useSocialPostBox';
import en from '@/i18n/locales/en.json';

import { OrderDetailsScreen } from '../OrderDetailsScreen';

import type { Order } from '../../types/order.types';
import type { SocialPostBox } from '@/features/loyalty/services/socialPostsService';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: () => undefined,
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

// The real hook, without the barrel's persister / NetInfo platform setup.
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

const mockGetOrderById = jest.fn();
const mockConfirmPickup = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
    getIssue: () => Promise.resolve(null),
    cancelOrder: jest.fn(),
    confirmPickup: (...args: unknown[]) => mockConfirmPickup(...args),
    retryPayment: jest.fn(),
  },
}));

jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));

/** The shown pool's status: `active`, or a round left `season_complete` before the endless rounds. */
let mockPoolStatus = 'active';
jest.mock('@/features/donations', () => ({
  useDonationStats: () => ({
    data: { totalDonations: 1240.5, mealCount: 413, status: mockPoolStatus },
  }),
}));

// The link box, through the real service: only the HTTP client is faked.
let mockBox: SocialPostBox | null = null;
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: () => Promise.resolve({ data: { status: 200, message: 'ok', data: mockBox } }),
    post: jest.fn(),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

// Per-order flags in memory, so "once per order" is real within a test.
const mockFlags = new Set<string>();
const mockMarked: string[] = [];
/** Mounted flags, told when one is forgotten (as forgetOrderFlag tells the real hook). */
const mockForgetListeners = new Set<(flag: string) => void>();
const forgetFlag = (flag: string) => {
  mockFlags.delete(flag);
  mockForgetListeners.forEach(listener => listener(flag));
};
jest.mock('../../hooks/useOncePerOrderFlag', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    REVIEWED_ORDERS_KEY: 'reviewed_orders',
    AFTER_PICKUP_SHOWN_KEY: 'impact_shown_orders',
    useOncePerOrderFlag: (key: string, id: string): [boolean, () => void] => {
      const [value, setValue] = mockReact.useState(() => mockFlags.has(`${key}:${id}`));
      mockReact.useEffect(() => {
        const listener = (flag: string) => {
          if (flag === `${key}:${id}`) setValue(false);
        };
        mockForgetListeners.add(listener);
        return () => {
          mockForgetListeners.delete(listener);
        };
      }, [key, id]);
      const mark = mockReact.useCallback(() => {
        mockFlags.add(`${key}:${id}`);
        mockMarked.push(key);
        setValue(true);
      }, [key, id]);
      return [value, mark];
    },
  };
});
jest.mock('../../hooks/usePaymentConfirmation', () => ({
  usePaymentConfirmation: () => ({
    session: { kind: null, id: 0, startedAt: 0, settled: false },
    onReturn: jest.fn(),
  }),
}));

/** Stands in for the review sheet: says whether it is open, and can report "reviewed". */
jest.mock('../../components/ReviewModal', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ReviewModal: ({ visible, onSuccess }: { visible: boolean; onSuccess: () => void }) =>
      visible ? (
        <RN.Pressable accessibilityRole='button' onPress={onSuccess}>
          <RN.Text>review-sheet-open</RN.Text>
        </RN.Pressable>
      ) : null,
  };
});

/** Stands in for the after-pickup sheet: what it was given, and its three exits. */
jest.mock('../../components/AfterPickupSheet', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    AfterPickupSheet: (props: {
      visible: boolean;
      reviewed: boolean;
      delivered: boolean;
      donation: unknown;
      onReviewed: () => void;
      onSeeHow: () => void;
      onClose: () => void;
    }) =>
      props.visible ? (
        <RN.View>
          <RN.Text>{`after-pickup-open reviewed=${String(props.reviewed)} delivered=${String(
            props.delivered,
          )}`}</RN.Text>
          <RN.Text>{`donation=${JSON.stringify(props.donation)}`}</RN.Text>
          <RN.Pressable onPress={props.onReviewed}>
            <RN.Text>after-pickup-review</RN.Text>
          </RN.Pressable>
          <RN.Pressable onPress={props.onSeeHow}>
            <RN.Text>after-pickup-see-how</RN.Text>
          </RN.Pressable>
          <RN.Pressable onPress={props.onClose}>
            <RN.Text>after-pickup-not-now</RN.Text>
          </RN.Pressable>
        </RN.View>
      ) : null,
  };
});
jest.mock('@/features/loyalty/components/WriteReviewSheet', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WriteReviewSheet: ({ visible }: { visible: boolean }) =>
      visible ? <RN.Text>write-review-open</RN.Text> : null,
  };
});
jest.mock('../../components/KonnectPaymentSheet', () => ({ KonnectPaymentSheet: () => null }));
/** Stands in for the code entry: one press confirms with a code. */
jest.mock('../../components/ConfirmPickupSection', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ConfirmPickupSection: ({ onConfirm }: { onConfirm: (code: string) => void }) => (
      <RN.Pressable onPress={() => onConfirm('123456')}>
        <RN.Text>confirm-pickup</RN.Text>
      </RN.Pressable>
    ),
  };
});
jest.mock('../../components/OrderDetailCards', () => ({
  OrderHeader: () => null,
  OrderItemsCard: () => null,
  OrderPricingCard: () => null,
  PickupDetailsCard: () => null,
}));
jest.mock('@/utils/analytics', () => ({ analytics: { trackPickupConfirmed: jest.fn() } }));

/** Can an order in this status be reviewed? Decided by hand, per status. */
const CAN_REVIEW: Record<OrderStatus, boolean> = {
  [OrderStatus.PENDING]: false,
  [OrderStatus.PENDING_PAYMENT]: false,
  [OrderStatus.RESERVED]: false,
  [OrderStatus.CONFIRMED]: false,
  [OrderStatus.READY_FOR_PICKUP]: false,
  [OrderStatus.PICKED_UP]: true,
  [OrderStatus.COMPLETED]: true,
  [OrderStatus.DRIVER_ASSIGNED]: false,
  [OrderStatus.OUT_FOR_DELIVERY]: false,
  [OrderStatus.DELIVERED]: true,
  [OrderStatus.CANCELLED]: false,
  [OrderStatus.EXPIRED]: false,
  [OrderStatus.REFUNDED]: false,
};

const DELIVERY_STATUSES: ReadonlySet<string> = new Set([
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
]);

const iso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

const makeOrder = (status: OrderStatus, donationAmount = 0): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-4821',
    establishmentId: { _id: 'est-1', name: 'Boulangerie Ennasr' },
    items: [],
    status,
    paymentStatus: PaymentStatus.PAID,
    paymentProvider: 'cash',
    deliveryMode: DELIVERY_STATUSES.has(status) ? 'delivery' : 'pickup',
    expiresAt: iso(120),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: iso(0),
      qrCode: '',
    },
    pricing: {
      subtotal: 10,
      discountAmount: 0,
      taxAmount: 0,
      deliveryFee: 0,
      total: 10,
      currency: 'TND',
    },
    donationAmount,
    createdAt: iso(-15),
    updatedAt: iso(-10),
  }) as unknown as Order;

const openBoxFor = (orderId: string, open = true): SocialPostBox => ({
  order: {
    id: orderId,
    orderNumber: 'ORD-4821',
    establishmentId: 'est-1',
    establishmentName: 'Boulangerie Ennasr',
    receivedAt: iso(-5),
  },
  open,
  claim: null,
  points: { video: 30, photo: 15, review: 10 },
});

let queryClient: QueryClient;

const renderWith = async (status: OrderStatus, donationAmount = 0) => {
  mockGetOrderById.mockResolvedValue(makeOrder(status, donationAmount));
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OrderDetailsScreen
          {...({
            navigation: { navigate: jest.fn(), goBack: jest.fn() },
            route: { key: 'OrderDetails', name: 'OrderDetails', params: { orderId: 'order-1' } },
          } as unknown as React.ComponentProps<typeof OrderDetailsScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(en.common.goBack);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
};

/** The sheet opens by itself 800 ms after the order loads; wait past that. */
const pastAutoPrompt = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 1000));
  });

const RATE_BAG = new RegExp(en.orders.rateBag);
const SHEET = /^after-pickup-open/;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
  mockConfirmPickup.mockReset();
  mockFlags.clear();
  mockForgetListeners.clear();
  mockMarked.length = 0;
  mockBox = null;
  mockPoolStatus = 'active';
});

afterEach(() => {
  queryClient.clear();
});

it('the table covers every OrderStatus', () => {
  expect(Object.keys(CAN_REVIEW).sort()).toEqual([...Object.values(OrderStatus)].sort());
});

describe.each(Object.values(OrderStatus))('an order %s, not reviewed on this phone', status => {
  const expected = CAN_REVIEW[status];

  it(`${expected ? 'offers' : 'does not offer'} "Rate your bag" and ${
    expected ? 'opens' : 'does not open'
  } the after-pickup sheet by itself`, async () => {
    await renderWith(status);

    expect(screen.queryByText(RATE_BAG) !== null).toBe(expected);

    await pastAutoPrompt();
    expect(screen.queryByText(SHEET) !== null).toBe(expected);
    // The review sheet is only ever opened by hand now.
    expect(screen.queryByText('review-sheet-open')).toBeNull();
  });
});

describe.each(Object.values(OrderStatus).filter(status => CAN_REVIEW[status]))(
  'an order %s',
  status => {
    it('already reviewed with no donation: offers nothing and opens nothing', async () => {
      mockFlags.add('reviewed_orders:order-1');
      await renderWith(status);

      expect(screen.queryByText(RATE_BAG)).toBeNull();
      await pastAutoPrompt();
      expect(screen.queryByText(SHEET)).toBeNull();
    });

    it('already reviewed with a donation: opens the sheet for the thank-you, without the rating', async () => {
      mockFlags.add('reviewed_orders:order-1');
      await renderWith(status, 0.12);

      await pastAutoPrompt();
      expect(screen.getByText(/^after-pickup-open reviewed=true/)).toBeTruthy();
      expect(
        screen.getByText(
          `donation=${JSON.stringify({
            amount: 0.12,
            currency: 'TND',
            together: { total: 1240.5, meals: 413 },
          })}`,
        ),
      ).toBeTruthy();
    });

    // The pool never ends (owner, 2026-11-18): a round still shown as
    // season_complete is not running, so this order's gift is not in its
    // total. The thank-you stays; the "together" line does not.
    it('already reviewed with a donation, the fund showing a completed round: thanks, without a "together" total', async () => {
      mockFlags.add('reviewed_orders:order-1');
      mockPoolStatus = 'season_complete';
      await renderWith(status, 0.12);

      await pastAutoPrompt();
      expect(
        screen.getByText(`donation=${JSON.stringify({ amount: 0.12, currency: 'TND' })}`),
      ).toBeTruthy();
    });

    it('closed once: does not open again on this phone', async () => {
      mockFlags.add('impact_shown_orders:order-1');
      await renderWith(status, 0.12);

      await pastAutoPrompt();
      expect(screen.queryByText(SHEET)).toBeNull();
      expect(screen.getByText(RATE_BAG)).toBeTruthy();
    });

    it(`says it was ${DELIVERY_STATUSES.has(status) ? 'delivered' : 'picked up'}`, async () => {
      await renderWith(status);

      await pastAutoPrompt();
      expect(
        screen.getByText(new RegExp(`delivered=${String(DELIVERY_STATUSES.has(status))}$`)),
      ).toBeTruthy();
    });
  },
);

describe('the after-pickup sheet', () => {
  it('"Not now" closes it and remembers it was shown', async () => {
    await renderWith(OrderStatus.PICKED_UP);
    await pastAutoPrompt();

    fireEvent.press(screen.getByText('after-pickup-not-now'));

    expect(screen.queryByText(SHEET)).toBeNull();
    expect(mockMarked).toEqual(['impact_shown_orders']);
    expect(screen.queryByText('write-review-open')).toBeNull();
  });

  it('"See how" closes it first, then opens Write Review', async () => {
    await renderWith(OrderStatus.DELIVERED);
    await pastAutoPrompt();

    fireEvent.press(screen.getByText('after-pickup-see-how'));

    expect(screen.queryByText(SHEET)).toBeNull();
    expect(screen.getByText('write-review-open')).toBeTruthy();
    expect(mockMarked).toEqual(['impact_shown_orders']);
  });

  it('a review sent from it marks the order reviewed and keeps the sheet open', async () => {
    await renderWith(OrderStatus.PICKED_UP, 0.12);
    await pastAutoPrompt();

    fireEvent.press(screen.getByText('after-pickup-review'));

    expect(mockMarked).toEqual(['reviewed_orders']);
    expect(screen.getByText(/^after-pickup-open reviewed=true/)).toBeTruthy();
    expect(screen.queryByText(RATE_BAG)).toBeNull();
  });
});

it('a delivered order the review sheet reports reviewed (posted, queued, or already reviewed) is marked on this phone', async () => {
  mockFlags.add('impact_shown_orders:order-1');
  await renderWith(OrderStatus.DELIVERED);

  fireEvent.press(screen.getByText(RATE_BAG));
  fireEvent.press(screen.getByText('review-sheet-open'));

  expect(mockMarked).toEqual(['reviewed_orders']);
  expect(screen.queryByText('review-sheet-open')).toBeNull();
});

describe('the share card', () => {
  const title = en.afterPickup.share.title.replace('{{points}}', '30');

  it('shows on the page of the bag the link box is open for, and opens Write Review', async () => {
    mockBox = openBoxFor('order-1');
    mockFlags.add('impact_shown_orders:order-1');
    await renderWith(OrderStatus.PICKED_UP);

    fireEvent.press(await screen.findByText(en.afterPickup.share.cta));

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText('write-review-open')).toBeTruthy();
  });

  it.each([
    ['the box is for another bag', () => openBoxFor('order-2')],
    ['a link was already sent for this bag', () => openBoxFor('order-1', false)],
    [
      'the customer has no bag in the box',
      () => ({ ...openBoxFor('x'), order: null, open: false }),
    ],
  ])('is not shown when %s', async (_case, box) => {
    mockBox = box();
    mockFlags.add('impact_shown_orders:order-1');
    await renderWith(OrderStatus.PICKED_UP);

    expect(screen.queryByText(en.afterPickup.share.cta)).toBeNull();
  });

  it('is not shown on an order that has not reached the customer, even with an open box', async () => {
    mockBox = openBoxFor('order-1');
    await renderWith(OrderStatus.READY_FOR_PICKUP);

    expect(screen.queryByText(en.afterPickup.share.cta)).toBeNull();
  });
});

describe('confirming the pickup', () => {
  it('reads the link box again, so the share card for this bag shows at once', async () => {
    // The box was read earlier (My Points), for the previous bag, and is fresh.
    queryClient.setQueryData(SOCIAL_POST_BOX_KEY, openBoxFor('order-0'));
    mockBox = openBoxFor('order-0');
    mockFlags.add('impact_shown_orders:order-1');
    mockConfirmPickup.mockResolvedValue({});
    await renderWith(OrderStatus.READY_FOR_PICKUP);
    expect(screen.queryByText(en.afterPickup.share.cta)).toBeNull();

    // The server moves the box to this bag when it is picked up.
    mockBox = openBoxFor('order-1');
    mockGetOrderById.mockResolvedValue(makeOrder(OrderStatus.PICKED_UP));
    fireEvent.press(screen.getByText('confirm-pickup'));

    expect(await screen.findByText(en.afterPickup.share.cta)).toBeTruthy();
  });
});

/**
 * The automatic open, under fake timers: the 800 ms pause is the window in
 * which a sheet opened by hand must win (DESIGN.md §13.5, one modal at a time).
 */
describe('the automatic open', () => {
  const renderNow = async (status: OrderStatus, donationAmount = 0) => {
    mockGetOrderById.mockResolvedValue(makeOrder(status, donationAmount));
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderDetailsScreen
            {...({
              navigation: { navigate: jest.fn(), goBack: jest.fn() },
              route: { key: 'OrderDetails', name: 'OrderDetails', params: { orderId: 'order-1' } },
            } as unknown as React.ComponentProps<typeof OrderDetailsScreen>)}
          />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    // The order loads; well inside the 800 ms pause.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText(en.common.goBack)).toBeTruthy();
  };
  const advance = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens 800 ms after the bag reached the customer', async () => {
    await renderNow(OrderStatus.PICKED_UP);

    await advance(650);
    expect(screen.queryByText(SHEET)).toBeNull();
    await advance(100);
    expect(screen.getByText(SHEET)).toBeTruthy();
  });

  it('does not open over "Rate your bag" pressed inside the pause, nor after it', async () => {
    await renderNow(OrderStatus.PICKED_UP, 0.12);

    fireEvent.press(screen.getByText(RATE_BAG));
    await advance(1000);

    expect(screen.getByText('review-sheet-open')).toBeTruthy();
    expect(screen.queryByText(SHEET)).toBeNull();

    // Reviewed and closed: the visit's one automatic open was spent.
    fireEvent.press(screen.getByText('review-sheet-open'));
    await advance(1000);
    expect(screen.queryByText(SHEET)).toBeNull();
  });

  it('does not open over Write Review opened from the share card inside the pause', async () => {
    mockBox = openBoxFor('order-1');
    await renderNow(OrderStatus.PICKED_UP);

    fireEvent.press(screen.getByText(en.afterPickup.share.cta));
    await advance(1000);

    expect(screen.getByText('write-review-open')).toBeTruthy();
    expect(screen.queryByText(SHEET)).toBeNull();
  });

  it('is considered once per visit: a reviewed flag cleared later does not open it', async () => {
    mockFlags.add('reviewed_orders:order-1');
    await renderNow(OrderStatus.PICKED_UP);
    await advance(1000);
    expect(screen.queryByText(SHEET)).toBeNull();

    // The offline queue refuses the review for good and forgets the flag.
    act(() => forgetFlag('reviewed_orders:order-1'));
    await advance(1000);

    expect(screen.getByText(RATE_BAG)).toBeTruthy();
    expect(screen.queryByText(SHEET)).toBeNull();
  });
});
