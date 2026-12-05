import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import { OrderDetailContent } from '@/components/dashboard/merchant/orders/orders-page';
import { useMerchantOrders, useOrderDetail } from '@/hooks/use-merchant-dashboard';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOrder, OrderStatus } from '@/types/dashboard';

/**
 * Five wrong codes lock an order. On a pickup order the merchant stands in front
 * of the customer, so the unlock sits on the order itself, in place of the
 * waiting line (owner rule: everything inline on the current screen). A delivery
 * order's code is the driver's and support's business, so it gets no such action.
 */

const mockGet = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/lib/api-client', () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const label = (locale: Locale, key: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'dashboard.merchantOrders' as never,
    }) as unknown as (key: string) => string
  )(key);

/** "Reference: ERR-…" in the locale, as `useFailureCopy` words it. */
const referenceLine = (locale: Locale, id: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'common' as never,
    }) as unknown as (key: string, values: Record<string, string>) => string
  )('errorReference', { id });

const order = (overrides: Partial<MerchantOrder> = {}): MerchantOrder => ({
  _id: '665f1c2e9b3e4a00123456a1',
  orderNumber: 'ORD-1',
  status: 'confirmed',
  paymentStatus: 'pending',
  paymentDetails: { method: 'cash', currency: 'TND' },
  customerId: { _id: 'cust-1', firstName: 'Amira', lastName: 'Ben Ali', email: 'a@example.com' },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  deliveryMode: 'pickup',
  pickupLocked: true,
  pickupDetails: { pickupCode: '0427' },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

const envelope = (data: unknown) => ({ data: { data, meta: {} } });

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;

beforeEach(() => {
  intlErrors = [];
  mockGet.mockReset();
  mockPatch.mockReset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
});

afterEach(() => {
  queryClient.clear();
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const unlockButton = (locale: Locale = 'en') =>
  screen.queryByRole('button', { name: label(locale, 'unlockPickup') });

describe('which orders carry the unlock', () => {
  const ALL_STATUSES: readonly [OrderStatus, boolean][] = [
    ['pending', true],
    ['pending_payment', true],
    ['reserved', true],
    ['confirmed', true],
    ['ready_for_pickup', true],
    ['driver_assigned', true],
    ['out_for_delivery', true],
    // Closed: no code is being handed over any more, so nothing to unlock.
    ['picked_up', false],
    ['delivered', false],
    ['completed', false],
    ['cancelled', false],
    ['expired', false],
    ['refunded', false],
  ];

  it.each(ALL_STATUSES)('a locked pickup order at %s: %s', (status, shown) => {
    renderIn('en', <OrderDetailContent order={order({ status })} onCancel={jest.fn()} />);

    expect(screen.queryAllByText(label('en', 'pickupLockedNotice'))).toHaveLength(shown ? 1 : 0);
    expect(unlockButton() !== null).toBe(shown);
  });

  it.each(ALL_STATUSES)('a locked delivery order at %s: never', status => {
    renderIn(
      'en',
      <OrderDetailContent
        order={order({ status, deliveryMode: 'delivery' })}
        onCancel={jest.fn()}
      />,
    );

    expect(screen.queryByText(label('en', 'pickupLockedNotice'))).toBeNull();
    expect(unlockButton()).toBeNull();
  });

  it('a locked order from before delivery existed is a pickup', () => {
    const { deliveryMode: _omitted, ...legacy } = order();
    renderIn('en', <OrderDetailContent order={legacy} onCancel={jest.fn()} />);

    expect(unlockButton()).not.toBeNull();
  });

  it.each([
    ['false', false],
    ['absent', undefined],
  ])('pickupLocked %s keeps the waiting line, no action', (_label, pickupLocked) => {
    const { pickupLocked: _dropped, ...open } = order();
    const shown = pickupLocked === undefined ? open : { ...open, pickupLocked };
    renderIn('en', <OrderDetailContent order={shown} onCancel={jest.fn()} />);

    expect(screen.getByText(label('en', 'waitingPickup'))).toBeInTheDocument();
    expect(unlockButton()).toBeNull();
  });

  it('takes the place of the waiting line: nobody is waiting on a locked code', () => {
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    expect(screen.queryByText(label('en', 'waitingPickup'))).toBeNull();
  });

  it.each(['en', 'fr', 'ar'] as const)('reads in %s', locale => {
    renderIn(locale, <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    expect(screen.getByText(label(locale, 'pickupLockedNotice'))).toBeInTheDocument();
    expect(unlockButton(locale)).not.toBeNull();
  });
});

describe('unlocking', () => {
  it('asks the server for that order, once', async () => {
    mockPatch.mockResolvedValue(envelope(order({ pickupLocked: false })));
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    fireEvent.click(unlockButton()!);

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith('/orders/665f1c2e9b3e4a00123456a1/unlock-pickup');
  });

  it('holds the button while the request runs, so a second tap sends nothing', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockPatch.mockReturnValue(new Promise(resolve => (answer = resolve)));
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    fireEvent.click(unlockButton()!);
    await waitFor(() => expect(unlockButton()).toBeDisabled());
    fireEvent.click(unlockButton()!);

    expect(mockPatch).toHaveBeenCalledTimes(1);
    await act(async () => answer(envelope(order({ pickupLocked: false }))));
  });

  // Both the drawer and the list read the order: both come back unlocked.
  it('reloads the order and the list, and the notice gives way to the waiting line', async () => {
    let locked = true;
    mockGet.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/orders/665f1c2e9b3e4a00123456a1'
          ? envelope(order({ pickupLocked: locked }))
          : envelope([order({ pickupLocked: locked })]),
      ),
    );
    mockPatch.mockImplementation(() => {
      locked = false;
      return Promise.resolve(envelope(order({ pickupLocked: false })));
    });

    function Drawer() {
      useMerchantOrders();
      const { data } = useOrderDetail('665f1c2e9b3e4a00123456a1');
      return data ? <OrderDetailContent order={data} onCancel={jest.fn()} /> : null;
    }
    renderIn('en', <Drawer />);
    await waitFor(() => expect(unlockButton()).not.toBeNull());
    const listLoads = () =>
      mockGet.mock.calls.filter(([url]) => String(url).includes('merchant-orders')).length;
    const before = listLoads();

    fireEvent.click(unlockButton()!);

    await waitFor(() => expect(screen.getByText(label('en', 'waitingPickup'))).toBeInTheDocument());
    expect(unlockButton()).toBeNull();
    expect(listLoads()).toBe(before + 1);
  });

  describe.each(['en', 'fr', 'ar'] as const)('when the server refuses, in %s', locale => {
    it.each([
      [
        'a refusal with no message',
        { response: { status: 403, data: { code: 'ORDER_NOT_YOURS' } } },
      ],
      ['no connection', new Error('Network Error')],
    ])('%s: translated, no reference, still locked, the button ready again', async (_l, error) => {
      mockPatch.mockRejectedValue(error);
      renderIn(locale, <OrderDetailContent order={order()} onCancel={jest.fn()} />);

      fireEvent.click(unlockButton(locale)!);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(label(locale, 'unlockPickupFailed'));
      expect(alert).not.toHaveTextContent(referenceLine(locale, ''));
      expect(screen.getByText(label(locale, 'pickupLockedNotice'))).toBeInTheDocument();
      expect(unlockButton(locale)).toBeEnabled();
    });

    it('a refusal the server explains: its own words and its reference, still locked', async () => {
      mockPatch.mockRejectedValue({
        response: {
          status: 409,
          data: { code: 'X', message: 'The customer has already left.', errorId: 'ERR-7F3A' },
        },
      });
      renderIn(locale, <OrderDetailContent order={order()} onCancel={jest.fn()} />);

      fireEvent.click(unlockButton(locale)!);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('The customer has already left.');
      expect(alert).toHaveTextContent(referenceLine(locale, 'ERR-7F3A'));
      expect(alert).not.toHaveTextContent(label(locale, 'unlockPickupFailed'));
      expect(unlockButton(locale)).toBeEnabled();
    });
  });

  // The customer's order was unlocked elsewhere: the row was stale, so reload it.
  it('an order someone else just unlocked refreshes instead of staying locked', async () => {
    let locked = true;
    mockGet.mockImplementation(() => Promise.resolve(envelope(order({ pickupLocked: locked }))));
    mockPatch.mockImplementation(() => {
      locked = false;
      return Promise.reject({ response: { status: 400, data: { code: 'ORDER_NOT_LOCKED' } } });
    });

    function Drawer() {
      const { data } = useOrderDetail('665f1c2e9b3e4a00123456a1');
      return data ? <OrderDetailContent order={data} onCancel={jest.fn()} /> : null;
    }
    renderIn('en', <Drawer />);
    await waitFor(() => expect(unlockButton()).not.toBeNull());

    fireEvent.click(unlockButton()!);

    await waitFor(() => expect(screen.getByText(label('en', 'waitingPickup'))).toBeInTheDocument());
    expect(unlockButton()).toBeNull();
  });

  it('takes the error down as soon as the merchant tries again', async () => {
    mockPatch.mockRejectedValueOnce(new Error('Network Error'));
    mockPatch.mockReturnValueOnce(new Promise(() => undefined));
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);
    fireEvent.click(unlockButton()!);
    await screen.findByRole('alert');

    fireEvent.click(unlockButton()!);

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
