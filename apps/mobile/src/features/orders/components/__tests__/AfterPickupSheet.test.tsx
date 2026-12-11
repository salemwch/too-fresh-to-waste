/**
 * AfterPickupSheet - the one sheet when a bag reaches the customer.
 *
 * - Each block is dropped when it has nothing to say: no donation, no
 *   thank-you; rated already, no rating.
 * - The points come from the server's box; until it answers, the sheet shows
 *   no number rather than one of its own.
 * - A review sent from it is the same request as one sent from the review
 *   sheet: both are driven from one table, so the two cannot drift.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { fakeDonationsServer, resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import { AfterPickupSheet, type AfterPickupDonation } from '../AfterPickupSheet';
import { ReviewModal } from '../ReviewModal';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

let mockBox: unknown = null;
const mockGet = jest.fn(() =>
  mockBox === null
    ? new Promise(() => undefined)
    : Promise.resolve({ data: { status: 200, message: 'ok', data: mockBox } }),
);
// The donation routes are the fake backend's; every other GET is the box read.
jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/services/apiClient'),
  apiClient: jest.requireActual<{ fakeApiClient: unknown }>('@/test-utils/fakeDonationsApi')
    .fakeApiClient,
}));
jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));
const mockEnqueue = jest.fn((..._args: unknown[]): string => 'queued');
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: { enqueue: (...args: unknown[]) => mockEnqueue(...args) },
}));
let mockOffline = false;
jest.mock('@/utils/offlineManager', () => ({ offlineManager: { isOffline: () => mockOffline } }));
const mockCreateReview = jest.fn();
jest.mock('@/features/offers/services/reviewsService', () => ({
  reviewsService: { createReview: (...args: unknown[]) => mockCreateReview(...args) },
}));
jest.mock('@/utils/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
  showInfoToast: jest.fn(),
}));

const ap = en.afterPickup;
const BAG = {
  id: 'order-9',
  orderNumber: 'ORD-9',
  establishmentId: 'est-1',
  establishmentName: 'Boulangerie Ennasr',
  receivedAt: '2026-10-26T09:00:00.000Z',
};
/** The box open for the sheet's own bag. */
const BOX = {
  order: BAG,
  open: true,
  claim: null,
  points: { video: 30, photo: 15, review: 10 },
};
const DONATION: AfterPickupDonation = {
  amount: 0.12,
  currency: 'TND',
  together: { total: 1240.5, meals: 413 },
};

let queryClient: QueryClient;
const wrap = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>{node}</ThemeProvider>
    </QueryClientProvider>,
  );

const handlers = () => ({ onReviewed: jest.fn(), onSeeHow: jest.fn(), onClose: jest.fn() });

function renderSheet(
  over: Partial<React.ComponentProps<typeof AfterPickupSheet>> = {},
  h = handlers(),
) {
  wrap(
    <AfterPickupSheet
      visible
      orderId='order-9'
      establishmentId='est-1'
      offerId='offer-3'
      shopName='Boulangerie Ennasr'
      delivered={false}
      donation={null}
      reviewed={false}
      {...h}
      {...over}
    />,
  );
  return h;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockBox = BOX;
  mockOffline = false;
  mockCreateReview.mockResolvedValue({});
  resetDonationsServer();
  fakeDonationsServer.otherGet = () => mockGet();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => {
  queryClient.clear();
});

describe('AfterPickupSheet blocks', () => {
  it('thanks for the donation, with everyone’s total, when the order carried one', async () => {
    renderSheet({ donation: DONATION });

    expect(screen.getByText(ap.thanksPickedUp)).toBeTruthy();
    expect(screen.getByText(ap.donationGave.replace('{{amount}}', '0.12 TND'))).toBeTruthy();
    expect(
      screen.getByText(
        i18next.t('afterPickup.donationTogether', { total: '1240.50 TND', count: 413 }),
      ),
    ).toBeTruthy();
  });

  it('a delivered bag says delivered', () => {
    renderSheet({ donation: DONATION, delivered: true });

    expect(screen.getByText(ap.thanksDelivered)).toBeTruthy();
    expect(screen.queryByText(ap.thanksPickedUp)).toBeNull();
  });

  it('the donation without the total while the stats load', () => {
    renderSheet({ donation: { amount: 0.12, currency: 'TND' } });

    expect(screen.getByText(ap.donationGave.replace('{{amount}}', '0.12 TND'))).toBeTruthy();
    expect(screen.queryByText(/1240/)).toBeNull();
  });

  it('no donation: no thank-you block', () => {
    renderSheet();

    expect(screen.queryByText(ap.thanksPickedUp)).toBeNull();
    expect(screen.getByText(en.orders.rateBag)).toBeTruthy();
  });

  it('rated already: no rating block, the rest stays', async () => {
    renderSheet({ reviewed: true, donation: DONATION });

    expect(screen.queryByText(en.orders.rateBag)).toBeNull();
    expect(screen.getByText(ap.thanksPickedUp)).toBeTruthy();
    expect(await screen.findByText(ap.moreTitle)).toBeTruthy();
  });

  it('shows the server’s points once the box answers', async () => {
    renderSheet();

    expect(
      await screen.findByText(i18next.t('afterPickup.sendReview', { count: 10 })),
    ).toBeTruthy();
    expect(screen.getByText('+30')).toBeTruthy();
    expect(screen.getByText('+15')).toBeTruthy();
  });

  it('shows no number of its own before the box answers', () => {
    mockBox = null;
    renderSheet();

    expect(screen.getByText(en.reviews.submit)).toBeTruthy();
    expect(screen.queryByText(/\+\d/)).toBeNull();
  });

  it('"See how" and "Not now" hand back to the screen', async () => {
    const h = renderSheet();

    fireEvent.press(await screen.findByText(ap.seeHow));
    fireEvent.press(screen.getByText(ap.notNow));

    expect(h.onSeeHow).toHaveBeenCalledTimes(1);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('AfterPickupSheet goal choice (owner, 2026-12-11)', () => {
  const WAITING = {
    count: 1,
    amount: 0.12,
    currency: 'TND',
    earliestDeadline: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    autoGoalCategory: 'TSHIRTS' as const,
  };

  it('offers the choice inside the thank-you block while gifts wait, and sends it from there', async () => {
    resetDonationsServer(WAITING);
    fakeDonationsServer.otherGet = () => mockGet();
    renderSheet({ donation: DONATION });

    const choice = await screen.findByTestId('goal-choice');
    expect(within(choice).getByText(en.donations.choice.title)).toBeTruthy();
    // Inside the thank-you, not a block of its own.
    const sheet = screen.getByTestId('after-pickup-sheet');
    expect(within(sheet).getByText(ap.thanksPickedUp)).toBeTruthy();

    fireEvent.press(within(choice).getByRole('radio', { name: en.donations.categories.MEDICINE }));
    fireEvent.press(within(choice).getByTestId('goal-choice-confirm'));

    expect(await screen.findByTestId('goal-choice-sent')).toBeTruthy();
    expect(fakeDonationsServer.choices).toEqual(['MEDICINE']);
    // The rest of the sheet is untouched: the review is still there to send.
    expect(screen.getByText(en.orders.rateBag)).toBeTruthy();
  });

  it('shows the thank-you without a choice when no gift waits', async () => {
    renderSheet({ donation: DONATION });

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.getByText(ap.thanksPickedUp)).toBeTruthy();
    expect(screen.queryByTestId('goal-choice')).toBeNull();
  });

  it('an order with no donation has no thank-you block, so no choice either', async () => {
    resetDonationsServer(WAITING);
    fakeDonationsServer.otherGet = () => mockGet();
    renderSheet({ donation: null });

    await waitFor(() => expect(screen.getByText(en.orders.rateBag)).toBeTruthy());
    expect(screen.queryByTestId('goal-choice')).toBeNull();
    expect(fakeDonationsServer.pendingReads).toBe(0);
  });
});

describe('AfterPickupSheet "want more points?"', () => {
  it('shows when the box is open for this bag', async () => {
    renderSheet();

    expect(await screen.findByText(ap.seeHow)).toBeTruthy();
    expect(screen.getByText(ap.moreTitle)).toBeTruthy();
  });

  it.each([
    ['open for another bag', { ...BOX, order: { ...BAG, id: 'order-other' } }],
    ['closed for this bag (a link sent)', { ...BOX, open: false }],
    ['empty (no bag yet)', { ...BOX, order: null, open: false }],
    // Unreachable by construction (the server opens the box only for a bag);
    // malformed, it must still read as closed, not throw.
    ['open with no bag (malformed)', { ...BOX, order: null }],
  ])('is not drawn when the box is %s', async (_case, box) => {
    mockBox = box;
    renderSheet();

    // The rating pill reads the same box: once it shows, the box has answered.
    expect(
      await screen.findByText(i18next.t('afterPickup.sendReview', { count: 10 })),
    ).toBeTruthy();
    expect(screen.queryByText(ap.moreTitle)).toBeNull();
    expect(screen.queryByText(ap.seeHow)).toBeNull();
    expect(screen.getByText(ap.notNow)).toBeTruthy();
  });

  it('is not drawn before the box loads', () => {
    mockBox = null;
    renderSheet();

    expect(screen.queryByText(ap.moreTitle)).toBeNull();
    expect(screen.queryByText(ap.seeHow)).toBeNull();
    expect(screen.getByText(ap.notNow)).toBeTruthy();
  });
});

describe('AfterPickupSheet review errors', () => {
  it('an online review the server refuses shows the error row, and keeps the sheet', async () => {
    mockCreateReview.mockRejectedValue(new Error('boom'));
    const h = renderSheet();
    rateAndTag();
    fireEvent.press(await screen.findByText(i18next.t('afterPickup.sendReview', { count: 10 })));

    expect(await screen.findByText(en.reviews.submitFailed)).toBeTruthy();
    expect(h.onReviewed).not.toHaveBeenCalled();
  });
});

/** The two places a review is written, with the button that sends it. */
const WRITERS = [
  {
    name: 'the after-pickup sheet',
    render: (onReviewed: () => void) => renderSheet({ onReviewed }),
    sendLabel: () => i18next.t('afterPickup.sendReview', { count: 10 }),
  },
  {
    name: 'the review sheet',
    render: (onReviewed: () => void) =>
      wrap(
        <ReviewModal
          visible
          orderId='order-9'
          establishmentId='est-1'
          offerId='offer-3'
          onClose={jest.fn()}
          onSuccess={onReviewed}
        />,
      ),
    sendLabel: () => en.reviews.submit,
  },
] as const;

const rateAndTag = () => {
  fireEvent.press(screen.getByLabelText(i18next.t('orders.a11yRateStar', { count: 4 })));
  fireEvent.press(screen.getByText(en.reviews.highlights.packaging));
  fireEvent.press(screen.getByText(en.reviews.highlights.foodQuality));
};

const EXPECTED_BODY = {
  type: 'order',
  establishmentId: 'est-1',
  orderId: 'order-9',
  offerId: 'offer-3',
  overallRating: 4,
  tags: ['packaged', 'food'],
};

describe.each(WRITERS)('a review written in $name', writer => {
  it('posts rating, tags in the order picked, and the ids', async () => {
    const onReviewed = jest.fn();
    writer.render(onReviewed);
    rateAndTag();
    fireEvent.press(await screen.findByText(writer.sendLabel()));

    await waitFor(() => expect(onReviewed).toHaveBeenCalledTimes(1));
    expect(mockCreateReview).toHaveBeenCalledWith(EXPECTED_BODY);
  });

  it('offline, queues that same body under the order', async () => {
    mockOffline = true;
    const onReviewed = jest.fn();
    writer.render(onReviewed);
    rateAndTag();
    fireEvent.press(await screen.findByText(writer.sendLabel()));

    expect(mockEnqueue).toHaveBeenCalledWith({
      id: 'REVIEW_SUBMIT:order-9',
      type: 'REVIEW_SUBMIT',
      payload: EXPECTED_BODY,
    });
    expect(onReviewed).toHaveBeenCalledTimes(1);
    expect(mockCreateReview).not.toHaveBeenCalled();
  });
});
