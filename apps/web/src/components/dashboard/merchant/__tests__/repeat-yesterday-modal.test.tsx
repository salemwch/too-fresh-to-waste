import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { RepeatYesterdayModal } from '../repeat-yesterday-modal';

import type { OfferShortcut, ReactivateOfferPayload } from '@/types/dashboard';

/**
 * "Repeat yesterday": yesterday's offers reviewed in one dialog, each with its
 * own quantity and window, published one call after the other to the existing
 * `PATCH /offers/:id/reactivate`. A call whose answer was lost is read back,
 * never sent again blindly. Driven through the real hooks and TanStack Query,
 * with only the HTTP service replaced.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    reactivateOffer: jest.fn(),
    getOffer: jest.fn(),
  },
}));
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: Record<'reactivateOffer' | 'getOffer', jest.Mock>;
  }
).dashboardService;

const MESSAGES = { en, fr, ar } as const;
const s = en.dashboard.merchantOffers;

/** 10:00 in Tunis on 10 March 2026 (09:00 UTC). */
const NOW = '2026-03-10T09:00:00.000Z';

function shortcut(id: string, over: Partial<OfferShortcut> = {}): OfferShortcut {
  return {
    id,
    title: `Panier ${id}`,
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 5,
    availableFrom: '2026-03-09T11:00:00.000Z',
    availableUntil: '2026-03-09T13:00:00.000Z',
    pickupTimeSlots: [{ startTime: '12:00', endTime: '14:00' }],
    status: 'expired',
    comebackCount: 2,
    establishment: { id: 'est-1', name: 'Boulangerie A' },
    repeatable: 'yes',
    ...over,
  };
}

const A = shortcut('A');
const CANCELLED = shortcut('B', { status: 'cancelled', totalQuantity: 3 });
const ON_SALE = shortcut('C', { status: 'active', repeatable: 'on_sale' });
const COLLECTING = shortcut('D', { status: 'sold_out', repeatable: 'collecting' });
const E = shortcut('E', {
  status: 'sold_out',
  totalQuantity: 7,
  pickupTimeSlots: [{ startTime: '18:00', endTime: '21:00' }],
});
const YESTERDAY = [A, CANCELLED, ON_SALE, COLLECTING, E];

/** A refused request: an Axios error with the API's body. */
const refused = (code: string, message: string) => ({
  isAxiosError: true,
  message: 'Request failed with status code 400',
  response: { status: 400, data: { status: 400, code, message } },
});
const NO_ANSWER = { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 30000ms' };
const ok = { data: { data: {} } };
/** The stored offer as `GET /offers/:id` returns it. */
const stored = (status: string, availableUntil: string) => ({
  data: { data: { status, availableUntil } },
});

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;
let onClose: jest.Mock;
let onReload: jest.Mock;
let onEditError: jest.Mock;
/** When the list was fetched: the dialog's "yesterday" is of that Tunisia day. */
let fetchedAt: number;
let multiShop: boolean;

beforeEach(() => {
  intlErrors = [];
  mockDashboard.reactivateOffer.mockReset();
  mockDashboard.getOffer.mockReset();
  onClose = jest.fn();
  onReload = jest.fn();
  onEditError = jest.fn();
  jest.useFakeTimers({ now: new Date(NOW), advanceTimers: true });
  fetchedAt = Date.now();
  multiShop = false;
});

afterEach(() => {
  jest.useRealTimers();
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function ui(locale: keyof typeof MESSAGES, yesterday: OfferShortcut[], truncated = false) {
  return (
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={e => intlErrors.push(e)}
      >
        <RepeatYesterdayModal
          yesterday={yesterday}
          truncated={truncated}
          fetchedAt={fetchedAt}
          multiShop={multiShop}
          onClose={onClose}
          onReload={onReload}
          onEditError={onEditError}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

function renderModal(
  yesterday = YESTERDAY,
  truncated = false,
  locale: keyof typeof MESSAGES = 'en',
) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(ui(locale, yesterday, truncated));
}

const checkbox = (o: OfferShortcut) =>
  screen.getByRole('checkbox', { name: `Repeat ${o.title}` }) as HTMLInputElement;
const row = (o: OfferShortcut) => screen.getByTestId(`repeat-row-${o.id}`);
const publishButton = () => screen.getByRole('button', { name: /^(Publish|Retry)/ });
const calledIds = () => mockDashboard.reactivateOffer.mock.calls.map(c => c[0] as string);
const payloadOf = (id: string) =>
  mockDashboard.reactivateOffer.mock.calls.find(c => c[0] === id)?.[1] as ReactivateOfferPayload;

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('the rows as the dialog opens', () => {
  it('ticks every repeatable row except a cancelled one, which stays selectable', () => {
    renderModal();

    expect(checkbox(A)).toBeChecked();
    expect(checkbox(E)).toBeChecked();
    expect(checkbox(CANCELLED)).not.toBeChecked();
    expect(checkbox(CANCELLED)).toBeEnabled();
    expect(within(row(CANCELLED)).getByText(s.repeatWasCancelled)).toBeInTheDocument();
  });

  it('a row on sale or still being collected cannot be ticked, and says why', () => {
    renderModal();

    expect(checkbox(ON_SALE)).toBeDisabled();
    expect(checkbox(ON_SALE)).not.toBeChecked();
    expect(checkbox(ON_SALE)).toHaveAccessibleDescription(s.repeatOnSale);
    expect(checkbox(COLLECTING)).toBeDisabled();
    expect(checkbox(COLLECTING)).not.toBeChecked();
    expect(checkbox(COLLECTING)).toHaveAccessibleDescription(s.repeatCollecting);
  });

  it('the cancelled row can be ticked and then publishes like the others', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    fireEvent.click(checkbox(CANCELLED));
    fireEvent.click(publishButton());

    await waitFor(() => expect(calledIds()).toEqual(['A', 'B', 'E']));
  });

  it('says only the first offers are shown when yesterday held more', () => {
    renderModal(YESTERDAY, true);
    expect(screen.getByText(`Showing the first 5 of yesterday's offers.`)).toBeInTheDocument();
  });

  it.each(['en', 'fr', 'ar'] as const)('renders in %s with every message present', locale => {
    renderModal(YESTERDAY, true, locale);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('the summary', () => {
  it('lists each selected offer with its own quantity and window, and the total', () => {
    renderModal();
    const summary = screen.getByRole('region', { name: s.repeatSummaryTitle });

    expect(summary).toHaveTextContent('Panier A: 5 bags, today from now until 14:00');
    expect(summary).toHaveTextContent('Panier E: 7 bags, today from now until 21:00');
    expect(summary).not.toHaveTextContent('Panier B');
    expect(summary).toHaveTextContent('12 bags in total');
  });

  it('a row changed in place changes only its own line', () => {
    renderModal();
    const summary = screen.getByRole('region', { name: s.repeatSummaryTitle });

    fireEvent.change(screen.getByRole('combobox', { name: 'Pickup until, Panier E' }), {
      target: { value: '22:30' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity of Panier A' }), {
      target: { value: '9' },
    });

    expect(summary).toHaveTextContent('Panier A: 9 bags, today from now until 14:00');
    expect(summary).toHaveTextContent('Panier E: 7 bags, today from now until 22:30');
    expect(summary).toHaveTextContent('16 bags in total');
  });

  it('keeps a quantity between 1 and 1000 once the field is left', () => {
    renderModal();
    const qty = screen.getByRole('spinbutton', { name: 'Quantity of Panier A' });

    fireEvent.change(qty, { target: { value: '5000' } });
    fireEvent.blur(qty);
    expect(qty).toHaveValue(1000);
    fireEvent.change(qty, { target: { value: '0' } });
    fireEvent.blur(qty);
    expect(qty).toHaveValue(1);
  });
});

describe('publishing', () => {
  it('sends each row its own request: now, its Tunisia window, its quantity, no price', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    fireEvent.click(publishButton());

    await waitFor(() => expect(calledIds()).toEqual(['A', 'E']));
    expect(payloadOf('A')).toEqual({
      availableFrom: NOW,
      availableUntil: '2026-03-10T14:00:00',
      pickupTimeSlots: [{ startTime: '10:00', endTime: '14:00' }],
      totalQuantity: 5,
      timezone: 'Africa/Tunis',
      isPickupToday: true,
    });
    expect(payloadOf('E')).toMatchObject({
      availableUntil: '2026-03-10T21:00:00',
      totalQuantity: 7,
    });
    expect(payloadOf('E')).not.toHaveProperty('pricing');
  });

  it('sends the calls one after the other: the second starts once the first has settled', async () => {
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValueOnce(ok);
    renderModal();

    fireEvent.click(publishButton());
    await waitFor(() => expect(calledIds()).toEqual(['A']));
    // Time passes while the first is in flight; the second is still not sent.
    await act(async () => {
      jest.advanceTimersByTime(65_000);
    });
    expect(calledIds()).toEqual(['A']);

    await act(async () => {
      first.resolve(ok);
    });
    await waitFor(() => expect(calledIds()).toEqual(['A', 'E']));
    // Each call carries the instant it left, not the one the dialog opened on.
    expect(new Date(payloadOf('E').availableFrom).getTime()).toBeGreaterThan(
      new Date(payloadOf('A').availableFrom).getTime(),
    );
  });

  it('one click is one run, however fast the second click comes', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    const button = publishButton();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    expect(calledIds()).toEqual(['A', 'E']);
  });

  it('a second click handled before React disables the button still starts no second run', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    const button = publishButton();
    // Both clicks inside one batch: React has not re-rendered between them, so
    // the button is still enabled for the second, as on a slow device.
    act(() => {
      button.click();
      button.click();
    });

    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    expect(calledIds()).toEqual(['A', 'E']);
  });

  it('the publish button and Close are disabled while the run goes', async () => {
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValue(ok);
    renderModal();

    fireEvent.click(publishButton());

    await waitFor(() =>
      expect(screen.getByRole('button', { name: s.repeatPublishing })).toBeDisabled(),
    );
    const closes = screen.getAllByRole('button', { name: s.repeatClose });
    for (const close of closes) expect(close).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      first.resolve(ok);
    });
    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
  });

  it('partial failure: the successes lock, and Retry sends only the failures', async () => {
    mockDashboard.reactivateOffer
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(refused('OFFER_HAS_RESERVATIONS', 'Still reserved by a customer.'));
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(E)).findByText('Still reserved by a customer.')).toBeInTheDocument();
    expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument();
    expect(checkbox(A)).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: 'Quantity of Panier A' })).toBeDisabled();
    expect(publishButton()).toHaveTextContent('Retry 1 offer');
    expect(mockDashboard.getOffer).not.toHaveBeenCalled(); // a refusal is not a lost answer

    mockDashboard.reactivateOffer.mockResolvedValueOnce(ok);
    fireEvent.click(publishButton());

    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['A', 'E', 'E']);
  });

  it('a failure with no server message shows the translated fallback, not the network text', async () => {
    mockDashboard.reactivateOffer.mockResolvedValueOnce(ok).mockRejectedValueOnce(NO_ANSWER);
    mockDashboard.getOffer.mockRejectedValue(NO_ANSWER);
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(E)).findByText(s.actionFailed)).toBeInTheDocument();
    expect(screen.queryByText(/timeout of/)).not.toBeInTheDocument();
  });
});

describe('a lost answer is read back, never sent again blindly', () => {
  it('a timeout, then the offer on sale with the window sent: published, no second call', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER).mockResolvedValueOnce(ok);
    // 14:00 in Tunis is 13:00 UTC.
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-10T13:00:00.000Z'));
    const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderModal();

    fireEvent.click(publishButton());

    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    expect(calledIds()).toEqual(['A', 'E']); // A sent once
    expect(mockDashboard.getOffer).toHaveBeenCalledWith('A');
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['merchant-dashboard', 'offer-shortcuts'],
    });
    invalidate.mockRestore();
  });

  it('a timeout, then the offer not on sale: failed and retryable', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER).mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockResolvedValue(stored('expired', '2026-03-09T13:00:00.000Z'));
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(publishButton()).toHaveTextContent('Retry 1 offer');

    mockDashboard.reactivateOffer.mockResolvedValueOnce(ok);
    fireEvent.click(publishButton());
    await waitFor(() => expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['A', 'E', 'A']);
  });

  it('a timeout, then the offer on sale with another window: failed (not the request sent)', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER).mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-10T14:00:00.000Z'));
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
  });

  it('a timeout, then the window sent but the offer not on sale: failed', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER).mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockResolvedValue(stored('cancelled', '2026-03-10T13:00:00.000Z'));
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
  });

  it('OFFER_CANNOT_REACTIVATE with the window sent on the server: published', async () => {
    mockDashboard.reactivateOffer
      .mockRejectedValueOnce(refused('OFFER_CANNOT_REACTIVATE', 'Only ended offers.'))
      .mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-10T13:00:00.000Z'));
    renderModal();

    fireEvent.click(publishButton());

    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    expect(screen.queryByText('Only ended offers.')).not.toBeInTheDocument();
    expect(calledIds()).toEqual(['A', 'E']);
  });

  it('OFFER_CANNOT_REACTIVATE for an offer on sale with another window: failed, with the reason', async () => {
    mockDashboard.reactivateOffer
      .mockRejectedValueOnce(refused('OFFER_CANNOT_REACTIVATE', 'Only ended offers.'))
      .mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-10T19:00:00.000Z'));
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText('Only ended offers.')).toBeInTheDocument();
  });

  it('the read-back failing too leaves it failed and retryable', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER).mockResolvedValueOnce(ok);
    mockDashboard.getOffer.mockRejectedValue(NO_ANSWER);
    renderModal();

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
    await waitFor(() => expect(publishButton()).toHaveTextContent('Retry 1 offer'));
  });
});

describe('the snapshot', () => {
  it('rows stay when the shortcuts come back without the published offers', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    const { rerender } = renderModal();

    fireEvent.click(publishButton());
    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    // The refetch: A and E are on sale now, so no longer yesterday's.
    rerender(ui('en', [CANCELLED, ON_SALE, COLLECTING]));

    expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument();
    expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument();
  });
});

describe("a row's Edit", () => {
  it('opens the single reactivate dialog in place of this one; a success there locks the row', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Panier A' }));
    const single = screen.getByRole('dialog', { name: s.reactivateTitle });
    expect(screen.queryByRole('dialog', { name: s.repeatTitle })).not.toBeInTheDocument();
    fireEvent.click(within(single).getByRole('button', { name: s.reactivate }));

    await screen.findByRole('dialog', { name: s.repeatTitle });
    expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument();
    expect(checkbox(A)).toBeDisabled();
    expect(payloadOf('A')).toHaveProperty('pricing'); // the single dialog's price
    // Publishing the rest does not send A again.
    fireEvent.click(publishButton());
    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['A', 'E']);
  });

  it('a refused Edit keeps the single dialog open and hands the error to the page', async () => {
    const error = refused('OFFER_HAS_RESERVATIONS', 'Still reserved.');
    mockDashboard.reactivateOffer.mockRejectedValue(error);
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Panier A' }));
    const single = screen.getByRole('dialog', { name: s.reactivateTitle });
    fireEvent.click(within(single).getByRole('button', { name: s.reactivate }));

    await waitFor(() => expect(onEditError).toHaveBeenCalledTimes(1));
    expect(onEditError.mock.calls[0]?.[0]).toBe(error);
    expect(screen.getByRole('dialog', { name: s.reactivateTitle })).toBeInTheDocument();
  });
});

describe('closing', () => {
  it('after a run, Close refreshes every offer cache', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();
    fireEvent.click(publishButton());
    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(2));
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(screen.getAllByRole('button', { name: s.repeatClose })[0] as HTMLElement);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['merchant-dashboard'] });
  });
});

/** Moves the clock to `iso` (the dialog is not re-rendered by it). */
function clockTo(iso: string): void {
  act(() => {
    jest.setSystemTime(new Date(iso));
  });
}
const untilSelect = (o: OfferShortcut) =>
  screen.getByRole('combobox', { name: `Pickup until, ${o.title}` });
const quantityField = (o: OfferShortcut) =>
  screen.getByRole('spinbutton', { name: `Quantity of ${o.title}` });
const TOO_SOON = s.repeatUntilTooSoon.replace('{minutes}', '30');

describe('a row whose window from yesterday is still open now', () => {
  // Sold out yesterday evening, inside a window that runs until 12:00 today
  // (11:00Z); it is 10:00 in Tunis.
  const OPEN = shortcut('F', {
    status: 'sold_out',
    availableFrom: '2026-03-09T20:00:00.000Z',
    availableUntil: '2026-03-10T11:00:00.000Z',
    pickupTimeSlots: [{ startTime: '21:00', endTime: '12:00' }],
  });

  it('is not ticked, says why, and stays selectable', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal([A, OPEN]);

    expect(checkbox(OPEN)).not.toBeChecked();
    expect(checkbox(OPEN)).toBeEnabled();
    expect(checkbox(OPEN)).toHaveAccessibleDescription(s.repeatWindowOpen);

    fireEvent.click(checkbox(OPEN));
    fireEvent.click(publishButton());
    await waitFor(() => expect(calledIds()).toEqual(['A', 'F']));
  });

  it('a window that closed at this very instant is ticked like any other', () => {
    renderModal([shortcut('G', { status: 'sold_out', availableUntil: NOW })]);
    expect(screen.getByRole('checkbox', { name: 'Repeat Panier G' })).toBeChecked();
  });
});

describe('the dialog going away mid-run', () => {
  it('unmounted while a call is in flight: no further call goes out', async () => {
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValue(ok);
    const { unmount } = renderModal();

    fireEvent.click(publishButton());
    await waitFor(() => expect(calledIds()).toEqual(['A']));
    unmount();
    await act(async () => {
      first.resolve(ok);
    });
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });

    expect(calledIds()).toEqual(['A']);
  });
});

describe('the Edit of a row while its reactivation is in flight', () => {
  it('cannot be closed, so the run can never send the same offer again', async () => {
    const edit = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(edit.promise).mockResolvedValue(ok);
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Panier A' }));
    const single = screen.getByRole('dialog', { name: s.reactivateTitle });
    fireEvent.click(within(single).getByRole('button', { name: s.reactivate }));
    await waitFor(() =>
      expect(within(single).getByRole('button', { name: s.reactivating })).toBeDisabled(),
    );

    // Cancel, the backdrop and Escape: none closes it while the answer is awaited.
    for (const cancel of screen.getAllByRole('button', { name: s.cancel })) fireEvent.click(cancel);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: s.reactivateTitle })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: s.repeatTitle })).not.toBeInTheDocument();

    await act(async () => {
      edit.resolve(ok);
    });
    await screen.findByRole('dialog', { name: s.repeatTitle });
    fireEvent.click(publishButton());
    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['A', 'E']);
  });
});

describe('the Tunisia day changes after the list was fetched', () => {
  it('past Tunisia midnight nothing is sent, not even a row closing at midnight; it says so', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();
    fireEvent.change(untilSelect(A), { target: { value: '00:00' } });

    clockTo('2026-03-10T23:10:00.000Z'); // 00:10 on the 11th in Tunis
    fireEvent.click(publishButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(s.repeatDayChanged);
    expect(mockDashboard.reactivateOffer).not.toHaveBeenCalled();
    expect(publishButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: s.repeatReload }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('a list fetched before Tunisia midnight and opened after it sends nothing', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    fetchedAt = Date.parse('2026-03-09T22:50:00.000Z'); // 23:50 on the 9th in Tunis
    renderModal();

    fireEvent.click(publishButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(s.repeatDayChanged);
    expect(mockDashboard.reactivateOffer).not.toHaveBeenCalled();
  });

  it('a run that crosses Tunisia midnight stops before the next call', async () => {
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValue(ok);
    clockTo('2026-03-10T22:20:00.000Z'); // 23:20 in Tunis
    fetchedAt = Date.now();
    renderModal();
    fireEvent.change(untilSelect(A), { target: { value: '00:00' } });
    fireEvent.change(untilSelect(E), { target: { value: '00:00' } });

    fireEvent.click(publishButton());
    await waitFor(() => expect(calledIds()).toEqual(['A']));
    clockTo('2026-03-10T23:01:00.000Z'); // 00:01 on the 11th in Tunis
    await act(async () => {
      first.resolve(ok);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(s.repeatDayChanged);
    expect(calledIds()).toEqual(['A']);
  });

  it.each(['en', 'fr', 'ar'] as const)('the message and its action exist in %s', async locale => {
    fetchedAt = Date.parse('2026-03-09T22:50:00.000Z');
    // Three ticked rows: every locale writes the count as a digit in Publish.
    renderModal([A, E, shortcut('I')], false, locale);
    const m = MESSAGES[locale].dashboard.merchantOffers;

    const publish = screen.getAllByRole('button').find(b => /3/.test(b.textContent ?? ''));
    fireEvent.click(publish as HTMLElement);

    expect(await screen.findByRole('alert')).toHaveTextContent(m.repeatDayChanged);
    expect(screen.getByRole('button', { name: m.repeatReload })).toBeInTheDocument();
  });
});

describe('a closing time too close when the row is sent', () => {
  it('comes within 30 minutes while the dialog is open: that row is not sent, the others are', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    clockTo('2026-03-10T12:45:00.000Z'); // 13:45 in Tunis; A closes at 14:00
    fireEvent.click(publishButton());

    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['E']);
    expect(within(row(A)).getByText(TOO_SOON)).toBeInTheDocument();
    expect(untilSelect(A)).toHaveAttribute('aria-invalid', 'true');
    expect(publishButton()).toBeDisabled();

    // A later time clears it, and only A goes.
    fireEvent.change(untilSelect(A), { target: { value: '15:00' } });
    expect(publishButton()).toHaveTextContent('Publish 1 offer');
    expect(publishButton()).toBeEnabled();
    fireEvent.click(publishButton());
    await waitFor(() => expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['E', 'A']);
    expect(payloadOf('A').availableUntil).toBe('2026-03-10T15:00:00');
  });

  it('passes while the dialog is open: that row is not sent', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal();

    clockTo('2026-03-10T13:10:00.000Z'); // 14:10 in Tunis; A closed at 14:00
    fireEvent.click(publishButton());

    await waitFor(() => expect(within(row(E)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['E']);
    expect(within(row(A)).getByText(TOO_SOON)).toBeInTheDocument();
  });

  it('exactly 30 minutes ahead is enough; 29 is not, and Publish says so before any click', () => {
    renderModal(); // 10:00 in Tunis
    fireEvent.change(untilSelect(A), { target: { value: '10:30' } });
    expect(publishButton()).toBeEnabled();
    expect(within(row(A)).queryByText(TOO_SOON)).not.toBeInTheDocument();

    clockTo('2026-03-10T09:01:00.000Z'); // 10:01: 29 minutes left
    fireEvent.change(untilSelect(E), { target: { value: '22:00' } }); // any change re-renders
    expect(within(row(A)).getByText(TOO_SOON)).toBeInTheDocument();
    expect(publishButton()).toBeDisabled();
  });
});

describe('a lost answer read back as sold out', () => {
  it('the window sent and sold out (the last bag went meanwhile): published', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER);
    mockDashboard.getOffer.mockResolvedValue(stored('sold_out', '2026-03-10T13:00:00.000Z'));
    renderModal([A]);

    fireEvent.click(publishButton());

    await waitFor(() => expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(calledIds()).toEqual(['A']);
  });

  it.each(['draft', 'expired', 'cancelled', 'pending'])(
    'the window sent but %s: failed',
    async status => {
      mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER);
      mockDashboard.getOffer.mockResolvedValue(stored(status, '2026-03-10T13:00:00.000Z'));
      renderModal([A]);

      fireEvent.click(publishButton());

      expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
    },
  );
});

describe('closing at midnight', () => {
  it('00:00 sends the next Tunisia day, and the read-back compares against that day', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER);
    // 00:00 on the 11th in Tunis is 23:00Z on the 10th.
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-10T23:00:00.000Z'));
    renderModal([A]);
    fireEvent.change(untilSelect(A), { target: { value: '00:00' } });

    fireEvent.click(publishButton());

    await waitFor(() => expect(within(row(A)).getByText(s.repeatPublished)).toBeInTheDocument());
    expect(payloadOf('A').availableUntil).toBe('2026-03-11T00:00:00');
    expect(payloadOf('A').pickupTimeSlots).toEqual([{ startTime: '10:00', endTime: '00:00' }]);
  });

  it('00:00 read back as the midnight that started today: failed', async () => {
    mockDashboard.reactivateOffer.mockRejectedValueOnce(NO_ANSWER);
    mockDashboard.getOffer.mockResolvedValue(stored('active', '2026-03-09T23:00:00.000Z'));
    renderModal([A]);
    fireEvent.change(untilSelect(A), { target: { value: '00:00' } });

    fireEvent.click(publishButton());

    expect(await within(row(A)).findByText(s.actionFailed)).toBeInTheDocument();
  });
});

describe('Retry after a partial run', () => {
  it('sends the failed row and any row ticked since, never a published one', async () => {
    mockDashboard.reactivateOffer
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(refused('OFFER_HAS_RESERVATIONS', 'Still reserved.'))
      .mockResolvedValue(ok);
    renderModal();

    fireEvent.click(publishButton());
    expect(await within(row(E)).findByText('Still reserved.')).toBeInTheDocument();

    fireEvent.click(checkbox(CANCELLED));
    expect(publishButton()).toHaveTextContent('Retry 2 offers');
    fireEvent.click(publishButton());

    await waitFor(() => expect(screen.getAllByText(s.repeatPublished)).toHaveLength(3));
    expect(calledIds()).toEqual(['A', 'E', 'B', 'E']);
  });
});

describe('the quantity field', () => {
  it('can be emptied while typing: clearing it then typing 5 gives 5', () => {
    renderModal();
    const qty = quantityField(A);

    fireEvent.change(qty, { target: { value: '' } });
    expect(qty).toHaveValue(null);
    fireEvent.change(qty, { target: { value: '5' } });
    expect(qty).toHaveValue(5);
  });

  it('empty blocks publishing and says why; a value lets it go again', () => {
    renderModal();
    const qty = quantityField(A);

    fireEvent.change(qty, { target: { value: '' } });
    fireEvent.blur(qty);

    expect(qty).toHaveValue(null);
    expect(qty).toHaveAttribute('aria-invalid', 'true');
    expect(within(row(A)).getByText(s.repeatQuantityRequired)).toBeInTheDocument();
    expect(publishButton()).toBeDisabled();

    fireEvent.change(qty, { target: { value: '3' } });
    expect(publishButton()).toBeEnabled();
  });

  it('is kept within 1 and 1000 on send, even if the field was never left', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    renderModal([A]);

    fireEvent.change(quantityField(A), { target: { value: '5000' } });
    fireEvent.click(publishButton());

    await waitFor(() => expect(calledIds()).toEqual(['A']));
    expect(payloadOf('A').totalQuantity).toBe(1000);
  });
});

describe('the start of each call is its own instant', () => {
  it('after the dialog stayed open for hours, and between two calls of one run', async () => {
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValue(ok);
    renderModal();

    clockTo('2026-03-10T12:00:00.000Z'); // three hours later, 13:00 in Tunis
    fireEvent.click(publishButton());
    await waitFor(() => expect(calledIds()).toEqual(['A']));
    expect(payloadOf('A').availableFrom).toBe('2026-03-10T12:00:00.000Z');
    expect(payloadOf('A').pickupTimeSlots[0]?.startTime).toBe('13:00');

    clockTo('2026-03-10T12:05:00.000Z');
    await act(async () => {
      first.resolve(ok);
    });
    await waitFor(() => expect(calledIds()).toEqual(['A', 'E']));
    expect(payloadOf('E').availableFrom).toBe('2026-03-10T12:05:00.000Z');
    expect(payloadOf('E').pickupTimeSlots[0]?.startTime).toBe('13:05');
  });
});

describe('the shop of each row', () => {
  const OTHER = shortcut('H', { establishment: { id: 'est-2', name: 'Patisserie B' } });

  it('is named when the owner has several shops', () => {
    multiShop = true;
    renderModal([A, OTHER]);
    expect(within(row(A)).getByText('Boulangerie A')).toBeInTheDocument();
    expect(within(row(OTHER)).getByText('Patisserie B')).toBeInTheDocument();
  });

  it('is not named for a single shop', () => {
    renderModal([A, OTHER]);
    expect(within(row(A)).queryByText('Boulangerie A')).not.toBeInTheDocument();
  });
});
