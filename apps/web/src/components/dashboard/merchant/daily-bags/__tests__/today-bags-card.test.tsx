import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { DailyBag } from '@/services/availability.service';
import { OPEN_ORDERS_STATE, myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment, ShopOrdersState } from '@/types/dashboard';

import { TodayBagsCard } from '../today-bags-card';

/**
 * The dashboard's Today's Surprise Bags, driven through the real hooks with
 * only the HTTP services replaced and the real toaster showing what the
 * merchant sees. Each decision goes to its route for that bag; a refusal says
 * the server's reason and its reference; the feature switched off hides the
 * card instead of showing an error on every dashboard.
 */

jest.mock('@/services/availability.service', () => ({
  availabilityService: {
    todayBags: jest.fn(),
    publishToday: jest.fn(),
    pauseToday: jest.fn(),
    resumeToday: jest.fn(),
    setTodayQuantity: jest.fn(),
  },
}));
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMyEstablishment: jest.fn(),
    pauseOffer: jest.fn(),
    resumeOffer: jest.fn(),
  },
}));

type Mocks = Record<string, jest.Mock>;
const mockDays = (
  jest.requireMock('@/services/availability.service') as { availabilityService: Mocks }
).availabilityService;
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as { dashboardService: Mocks }
).dashboardService;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.dailyBags;

const envelope = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } });
const refused = (status: number, code: string, message: string) => ({
  isAxiosError: true,
  message: `Request failed with status code ${status}`,
  response: { status, data: { status, code, message, errorId: 'ERR-DAY-9' } },
});

/**
 * What the server sends as each state's `actions` before the pickup ends
 * (`dayActions` in the backend's `day-plan.util.ts`, the offer allowing it).
 * The card shows these, and nothing it works out itself.
 */
const SERVER_ACTIONS: Readonly<Record<DailyBag['state'], DailyBag['actions']>> = {
  planned: ['publish', 'quantity', 'pause'],
  adjusted: ['publish', 'quantity', 'pause'],
  not_scheduled: ['publish', 'quantity', 'pause'],
  paused: ['quantity', 'resume'],
  failed: ['publish', 'quantity', 'pause'],
  published: ['quantity', 'pauseSale'],
  cancelled: ['publish', 'quantity'],
  ended: [],
  switched_off: [],
  setup_needed: [],
};

const BAG: DailyBag = {
  listingId: 'listing-1',
  name: 'Panier du soir',
  date: '2026-12-03',
  state: 'planned',
  actions: SERVER_ACTIONS.planned,
  quantity: 5,
  autoPublish: false,
  saleTime: '18:30',
  pickupWindow: { start: '19:00', end: '21:00' },
};

/** The bag in `state`, with the actions the server sends for it. */
const inState = (state: DailyBag['state']): DailyBag => ({
  ...BAG,
  state,
  actions: SERVER_ACTIONS[state],
});

const onSale = (booked: { reserved: number; sold: number }, total = 5): DailyBag => ({
  ...inState('published'),
  quantity: total,
  offer: {
    id: 'offer-1',
    status: 'active',
    totalQuantity: total,
    reservedQuantity: booked.reserved,
    soldQuantity: booked.sold,
  },
});

/** The shop taking orders, as `my-establishment` says it (`ordersState`). */
const OPEN_SHOP = OPEN_ORDERS_STATE;
const shopWith = (ordersState: ShopOrdersState): MyEstablishment =>
  myEstablishment({ ordersState });

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of [...Object.values(mockDays), ...Object.values(mockDashboard)]) fn.mockReset();
  mockDashboard.getMyEstablishment.mockResolvedValue(envelope([shopWith(OPEN_SHOP)]));
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function renderCard(bags: DailyBag[] | Error | object, locale: Locale = 'en') {
  if (bags instanceof Array) mockDays.todayBags.mockResolvedValue(envelope(bags));
  else mockDays.todayBags.mockRejectedValue(bags);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>
        <TodayBagsCard />
        <Toaster />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

/** Runs `body` with the clock at `iso`, the clock still moving so the queries answer. */
async function atTime(iso: string, body: () => Promise<void>) {
  jest.useFakeTimers({ now: new Date(iso), advanceTimers: true });
  try {
    await body();
  } finally {
    jest.useRealTimers();
  }
}

const row = async () => (await screen.findByText('Panier du soir')).closest('li') as HTMLElement;

describe("Today's Surprise Bags", () => {
  it("reads the picked shop's bags: the first shop when none is picked", async () => {
    renderCard([BAG]);
    await row();
    expect(mockDays.todayBags).toHaveBeenCalledWith('shop-1');
  });

  it('a bag waiting for its Yes has one large Publish button that puts it on sale', async () => {
    renderCard([BAG]);
    mockDays.publishToday.mockResolvedValue(envelope(onSale({ reserved: 0, sold: 0 })));
    const bag = await row();

    expect(within(bag).getByText(copy.askLine)).toBeInTheDocument();
    fireEvent.click(within(bag).getByRole('button', { name: 'Publish 5 bags' }));

    await waitFor(() => expect(within(bag).getByText(copy.state.published)).toBeInTheDocument());
    expect(mockDays.publishToday).toHaveBeenCalledWith('listing-1');
    expect(within(bag).queryByRole('button', { name: /Publish/ })).toBeNull();
  });

  it('an automatic bag says when it goes on sale by itself', async () => {
    // 10:00 UTC is 11:00 in Tunis, hours before the 18:30 sale.
    await atTime('2026-12-03T10:00:00Z', async () => {
      renderCard([{ ...BAG, autoPublish: true }]);
      expect(
        within(await row()).getByText(
          'Goes on sale by itself at 18:30. Change or pause before then.',
        ),
      ).toBeInTheDocument();
    });
  });

  describe('an automatic bag past its sale time goes on sale at the next sweep, and says so', () => {
    // 17:45 UTC is 18:45 in Tunis: past the 18:30 sale, before the 21:00 pickup end.
    const PAST_SALE = '2026-12-03T17:45:00Z';
    const auto = (over: Partial<DailyBag>): DailyBag => ({
      ...inState(over.state ?? 'planned'),
      autoPublish: true,
      ...over,
    });

    it.each([
      ['planned', copy.dueLine],
      ['adjusted', copy.dueLine],
      // The first + makes the day `adjusted`; a resume makes it `planned` again.
      ['not_scheduled', copy.notScheduledDueLine],
      ['paused', copy.pausedDueLine],
    ] as const)('%s', async (state, line) => {
      await atTime(PAST_SALE, async () => {
        renderCard([auto({ state })]);
        expect(within(await row()).getByText(line)).toBeInTheDocument();
      });
    });

    it('a bag that asks every day still waits for its Yes', async () => {
      await atTime(PAST_SALE, async () => {
        renderCard([BAG]);
        expect(within(await row()).getByText(copy.askLine)).toBeInTheDocument();
      });
    });

    it("a day that is not today's (the card read before midnight) is not due", async () => {
      await atTime(PAST_SALE, async () => {
        renderCard([auto({ date: '2026-12-02', state: 'paused' })]);
        const bag = await row();
        expect(within(bag).queryByText(copy.pausedDueLine)).toBeNull();
      });
    });

    it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
      await atTime(PAST_SALE, async () => {
        renderCard([auto({ state: 'paused' })], locale);
        const words = MESSAGES[locale].dashboard.dailyBags;
        expect(within(await row()).getByText(words.pausedDueLine)).toBeInTheDocument();
      });
    });
  });

  it("each sale waits for its own pause: a second bag's pause does not free the first", async () => {
    const first = onSale({ reserved: 0, sold: 0 });
    const second: DailyBag = {
      ...first,
      listingId: 'listing-2',
      name: 'Panier du midi',
      ...(first.offer ? { offer: { ...first.offer, id: 'offer-2' } } : {}),
    };
    renderCard([first, second]);
    const answers = new Map<string, () => void>();
    mockDashboard.pauseOffer.mockImplementation(
      (offerId: string) =>
        new Promise(resolve => {
          answers.set(offerId, () => resolve(envelope({ _id: offerId, status: 'paused' })));
        }),
    );
    const a = await row();
    const b = (await screen.findByText('Panier du midi')).closest('li') as HTMLElement;
    const pause = (bag: HTMLElement) => within(bag).getByRole('button', { name: copy.pauseSale });

    fireEvent.click(pause(a));
    await waitFor(() => expect(pause(a)).toBeDisabled());
    fireEvent.click(pause(b));
    await waitFor(() => expect(pause(b)).toBeDisabled());
    expect(pause(a)).toBeDisabled();

    await act(async () => answers.get('offer-2')?.());
    await waitFor(() => expect(pause(b)).toBeEnabled());
    expect(pause(a)).toBeDisabled();
    await act(async () => answers.get('offer-1')?.());
  });

  it('each bag waits for its own answer: a second bag tapped meanwhile does not free the first', async () => {
    const second: DailyBag = { ...BAG, listingId: 'listing-2', name: 'Panier du midi' };
    renderCard([BAG, second]);
    const answers = new Map<string, () => void>();
    mockDays.setTodayQuantity.mockImplementation(
      (listingId: string, quantity: number) =>
        new Promise(resolve => {
          const bag = listingId === BAG.listingId ? BAG : second;
          answers.set(listingId, () => resolve(envelope({ ...bag, state: 'adjusted', quantity })));
        }),
    );
    const first = await row();
    const other = (await screen.findByText('Panier du midi')).closest('li') as HTMLElement;
    const plus = (bag: HTMLElement) => within(bag).getByRole('button', { name: copy.increase });

    fireEvent.click(plus(first));
    await waitFor(() => expect(plus(first)).toBeDisabled());
    fireEvent.click(plus(other));
    await waitFor(() => expect(plus(other)).toBeDisabled());
    // The first request still runs: its bag still waits.
    expect(plus(first)).toBeDisabled();

    await act(async () => answers.get('listing-2')?.());
    await waitFor(() => expect(plus(other)).toBeEnabled());
    expect(plus(first)).toBeDisabled();

    await act(async () => answers.get('listing-1')?.());
    await waitFor(() => expect(plus(first)).toBeEnabled());
  });

  it('minus and plus change the number by one', async () => {
    renderCard([BAG]);
    mockDays.setTodayQuantity.mockResolvedValue(envelope({ ...inState('adjusted'), quantity: 6 }));
    const bag = await row();

    fireEvent.click(within(bag).getByRole('button', { name: copy.increase }));
    await waitFor(() => expect(within(bag).getByText(copy.state.adjusted)).toBeInTheDocument());
    expect(mockDays.setTodayQuantity).toHaveBeenCalledWith('listing-1', 6);

    // The buttons wait for the answer, then take the next tap.
    const decrease = within(bag).getByRole('button', { name: copy.decrease });
    await waitFor(() => expect(decrease).toBeEnabled());
    fireEvent.click(decrease);
    await waitFor(() => expect(mockDays.setTodayQuantity).toHaveBeenLastCalledWith('listing-1', 5));
  });

  it('on sale, the number never goes below the bags booked', async () => {
    renderCard([onSale({ reserved: 2, sold: 1 }, 3)]);
    const bag = await row();

    expect(within(bag).getByRole('button', { name: copy.decrease })).toBeDisabled();
    expect(within(bag).getByText('3 booked')).toBeInTheDocument();
  });

  it('one bag before the sale cannot go to zero', async () => {
    renderCard([{ ...BAG, quantity: 1 }]);
    expect(within(await row()).getByRole('button', { name: copy.decrease })).toBeDisabled();
  });

  it('Pause today, then Resume', async () => {
    renderCard([BAG]);
    mockDays.pauseToday.mockResolvedValue(envelope({ ...inState('paused') }));
    mockDays.resumeToday.mockResolvedValue(envelope(BAG));
    const bag = await row();

    fireEvent.click(within(bag).getByRole('button', { name: copy.pauseToday }));
    const resume = await within(bag).findByRole('button', { name: copy.resumeToday });
    expect(within(bag).queryByRole('button', { name: /Publish/ })).toBeNull();

    fireEvent.click(resume);
    await within(bag).findByRole('button', { name: 'Publish 5 bags' });
    expect(mockDays.pauseToday).toHaveBeenCalledWith('listing-1');
    expect(mockDays.resumeToday).toHaveBeenCalledWith('listing-1');
  });

  it('a refused day says why, and Retry publishes it again', async () => {
    renderCard([
      { ...inState('failed'), failure: { code: 'SHOP_PAUSED', at: '2026-12-03T17:30:00Z' } },
    ]);
    const bag = await row();

    expect(within(bag).getByRole('alert')).toHaveTextContent(copy.failure.SHOP_PAUSED);
    mockDays.publishToday.mockResolvedValue(envelope(onSale({ reserved: 0, sold: 0 })));
    fireEvent.click(within(bag).getByRole('button', { name: copy.retry }));
    await waitFor(() => expect(mockDays.publishToday).toHaveBeenCalledWith('listing-1'));
  });

  it("a day refused while the owner's account is inactive: no Retry while held, Retry once released", async () => {
    const failed = {
      ...inState('failed'),
      failure: { code: 'DAILY_BAG_OWNER_INACTIVE' as const, at: '2026-12-03T17:30:00Z' },
    };
    // Held: the server leaves Publish out of the day's actions (`dayActions`'s `held`).
    const held = renderCard([
      { ...failed, actions: failed.actions.filter(action => action !== 'publish') },
    ]);
    const heldBag = await row();
    expect(within(heldBag).getByRole('alert')).toHaveTextContent(
      copy.failure.DAILY_BAG_OWNER_INACTIVE,
    );
    expect(within(heldBag).queryByRole('button', { name: copy.retry })).toBeNull();
    held.unmount();

    renderCard([failed]);
    expect(within(await row()).getByRole('button', { name: copy.retry })).toBeInTheDocument();
  });

  it('a refusal it does not word reads as the general line', async () => {
    renderCard([{ ...inState('failed'), failure: { code: 'OFFER_PRICING', at: 'x' } }]);
    expect(within(await row()).getByRole('alert')).toHaveTextContent(copy.failure.other);
  });

  it.each([
    'DAILY_BAG_OWNER_INACTIVE',
    'DAILY_BAG_WINDOW_OVER',
    'DAILY_BAG_PUBLISH_FAILED',
  ] as const)('a day the schedule refused with %s says its own reason', async code => {
    renderCard([{ ...inState('failed'), failure: { code, at: '2026-12-03T17:30:00Z' } }]);
    const alert = within(await row()).getByRole('alert');
    expect(alert).toHaveTextContent(copy.failure[code]);
    expect(alert).not.toHaveTextContent(copy.failure.other);
  });

  describe('only the buttons the server accepts now (`actions`)', () => {
    const noDecision = (bag: HTMLElement) => {
      expect(within(bag).queryByRole('button', { name: copy.increase })).toBeNull();
      expect(within(bag).queryByRole('button', { name: copy.decrease })).toBeNull();
      expect(within(bag).queryByRole('button', { name: copy.reopen })).toBeNull();
      expect(within(bag).queryByRole('button', { name: /Publish/ })).toBeNull();
    };

    it.each(['published', 'cancelled'] as const)(
      'a %s day after the pickup end has no stepper and no Reopen',
      async state => {
        const day = onSale({ reserved: 0, sold: 0 });
        renderCard([
          {
            ...day,
            state,
            actions: [],
            ...(day.offer
              ? { offer: { ...day.offer, status: state === 'cancelled' ? 'cancelled' : 'expired' } }
              : {}),
          },
        ]);
        noDecision(await row());
      },
    );

    it.each(['suspended', 'expired'] as const)(
      'a day whose offer is %s has no stepper',
      async status => {
        const day = onSale({ reserved: 0, sold: 0 });
        renderCard([
          { ...day, actions: [], ...(day.offer ? { offer: { ...day.offer, status } } : {}) },
        ]);
        const bag = await row();
        noDecision(bag);
        expect(within(bag).queryByRole('button', { name: copy.pauseSale })).toBeNull();
      },
    );

    it('a day whose offer was deleted lets go of it and shows Publish', async () => {
      // `dayPlan`: an offer gone is not on sale, the shop may publish a replacement.
      renderCard([{ ...inState('adjusted'), offer: undefined }]);
      const bag = await row();
      expect(within(bag).getByRole('button', { name: 'Publish 5 bags' })).toBeEnabled();
      expect(within(bag).getByRole('button', { name: copy.increase })).toBeEnabled();
    });

    it('a day off the week the server lets pause shows Pause today', async () => {
      renderCard([inState('not_scheduled')]);
      expect(
        within(await row()).getByRole('button', { name: copy.pauseToday }),
      ).toBeInTheDocument();
    });

    it('a state that usually takes a number shows none when the server leaves it out', async () => {
      renderCard([{ ...inState('planned'), actions: ['publish'] }]);
      const bag = await row();
      expect(within(bag).getByRole('button', { name: 'Publish 5 bags' })).toBeInTheDocument();
      expect(within(bag).queryByRole('button', { name: copy.increase })).toBeNull();
      expect(within(bag).queryByRole('button', { name: copy.pauseToday })).toBeNull();
    });
  });

  it('a refused publish says the server reason and its reference, and reads the day again', async () => {
    renderCard([BAG]);
    mockDays.publishToday.mockRejectedValue(
      refused(
        403,
        'SHOP_PAUSED',
        'Your shop is paused. Resume taking orders to put an offer on sale.',
      ),
    );
    const bag = await row();

    fireEvent.click(within(bag).getByRole('button', { name: 'Publish 5 bags' }));

    expect(
      await screen.findByText('Your shop is paused. Resume taking orders to put an offer on sale.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/ERR-DAY-9/)).toBeInTheDocument();
    await waitFor(() => expect(mockDays.todayBags).toHaveBeenCalledTimes(2));
  });

  describe("the sale's own Pause and Resume follow the server's `actions`", () => {
    const pausedSale = (): DailyBag => {
      const day = onSale({ reserved: 0, sold: 0 });
      return {
        ...day,
        actions: ['quantity', 'resumeSale'],
        ...(day.offer ? { offer: { ...day.offer, status: 'paused' } } : {}),
      };
    };

    it('an offer on sale the server will not pause has no Pause sale', async () => {
      renderCard([{ ...onSale({ reserved: 0, sold: 0 }), actions: ['quantity'] }]);
      const bag = await row();
      expect(within(bag).getByRole('button', { name: copy.increase })).toBeInTheDocument();
      expect(within(bag).queryByRole('button', { name: copy.pauseSale })).toBeNull();
    });

    it('a paused sale the server will resume, in a shop taking orders, shows Resume sale', async () => {
      renderCard([pausedSale()]);
      const bag = await row();
      expect(within(bag).getByRole('button', { name: copy.resumeSale })).toBeEnabled();
      expect(within(bag).queryByRole('button', { name: copy.pauseSale })).toBeNull();
    });

    it.each([
      ['paused by the shop', { ...OPEN_SHOP, paused: true, canPause: false, canResume: true }],
      ['stopped by the platform', { ...OPEN_SHOP, block: 'ESTABLISHMENT_SUSPENDED' }],
      ['whose trial ended', { ...OPEN_SHOP, block: 'TRIAL_EXPIRED' }],
    ] as const)('no Resume sale in a shop %s: the shop check refuses it', async (_name, state) => {
      mockDashboard.getMyEstablishment.mockResolvedValue(envelope([shopWith(state)]));
      renderCard([pausedSale()]);
      const bag = await row();
      await waitFor(() =>
        expect(within(bag).queryByRole('button', { name: copy.resumeSale })).toBeNull(),
      );
    });
  });

  it("a day on sale pauses and resumes through its offer's routes", async () => {
    renderCard([onSale({ reserved: 0, sold: 0 })]);
    mockDashboard.pauseOffer.mockResolvedValue(envelope({ _id: 'offer-1', status: 'paused' }));
    const bag = await row();

    fireEvent.click(within(bag).getByRole('button', { name: copy.pauseSale }));
    await waitFor(() => expect(mockDashboard.pauseOffer).toHaveBeenCalledWith('offer-1'));
    expect(within(bag).queryByRole('button', { name: copy.pauseToday })).toBeNull();
  });

  it.each([
    ['setup_needed', copy.finishSetup],
    ['switched_off', copy.switchedOffLine],
    ['ended', copy.endedLine],
  ] as const)('%s offers no decision on the day', async (state, line) => {
    renderCard([inState(state)]);
    const bag = await row();
    expect(within(bag).getByText(line)).toBeInTheDocument();
    for (const name of [/Publish/, copy.pauseToday, copy.increase]) {
      expect(within(bag).queryByRole('button', { name })).toBeNull();
    }
  });

  it('no bag yet: says so and leads to the Offers page to set one up', async () => {
    renderCard([]);
    expect(await screen.findByText(copy.empty)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: copy.setUp })).toHaveAttribute(
      'href',
      expect.stringContaining('/merchant/offers'),
    );
  });

  it('the feature switched off hides the card', async () => {
    const { container } = renderCard(
      refused(403, 'DAILY_BAGS_UNAVAILABLE', 'Scheduled Surprise Bags are not available yet.'),
    );
    await waitFor(() => expect(container.querySelector('[aria-hidden="true"]')).toBeNull());
    // Not asked again: switched off stays off until the page is read again.
    expect(mockDays.todayBags).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('the feature switched off is not polled every minute', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      renderCard(refused(403, 'DAILY_BAGS_UNAVAILABLE', 'Not available yet.'));
      await waitFor(() => expect(mockDays.todayBags).toHaveBeenCalledTimes(1));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3 * 60_000);
      });
      expect(mockDays.todayBags).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('today is read again every minute while the feature is on', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      renderCard([BAG]);
      await waitFor(() => expect(mockDays.todayBags).toHaveBeenCalledTimes(1));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(61_000);
      });
      expect(mockDays.todayBags).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failed read says so with the reason and reference, and Retry reads again', async () => {
    renderCard(refused(500, 'INTERNAL', 'Something went wrong on our side.'));

    // A failure that may pass is asked once more first (about a second).
    expect(await screen.findByText(copy.loadFailed, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(mockDays.todayBags).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Something went wrong on our side.')).toBeInTheDocument();
    mockDays.todayBags.mockResolvedValue(envelope([BAG]));
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('Panier du soir')).toBeInTheDocument();
  });

  it.each(['en', 'fr', 'ar'] as const)('every state is worded in %s', async locale => {
    const states = Object.keys(copy.state) as DailyBag['state'][];
    renderCard(
      states.map((state, i) => ({ ...inState(state), listingId: `l-${i}`, name: `Bag ${state}` })),
      locale,
    );
    await screen.findByText('Bag planned');
    for (const state of states) {
      expect(screen.getByText(MESSAGES[locale].dashboard.dailyBags.state[state])).toBeVisible();
    }
  });

  describe("the bag's photo (owner, 2026-12-06)", () => {
    const PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/panier.webp';
    const SHOP_PHOTO = 'https://example.supabase.co/storage/v1/object/public/shops/vitrine.webp';

    it('a bag with a photo shows it, and no reminder', async () => {
      renderCard([{ ...BAG, image: PHOTO }]);
      const bag = await row();
      expect(within(bag).getByRole('img', { name: 'Photo of Panier du soir' })).toHaveAttribute(
        'src',
        PHOTO,
      );
      expect(within(bag).queryByText(copy.photoReminder)).toBeNull();
    });

    it('a bag with no photo says bags with one sell better, and leads to the bag form', async () => {
      renderCard([BAG]);
      const bag = await row();
      expect(within(bag).getByText(copy.photoReminder)).toBeInTheDocument();
      expect(within(bag).getByRole('link', { name: copy.addPhoto })).toHaveAttribute(
        'href',
        expect.stringContaining('/merchant/offers'),
      );
    });

    it("a bag with no photo and a shop with none shows the shop's cover, named by the shop", async () => {
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([myEstablishment({ type: 'bakery', images: [] })]),
      );
      renderCard([BAG]);
      const bag = await row();
      const cover = within(bag).getByRole('img', { name: 'Boulangerie A' });
      expect(cover).toBe(within(bag).getByTestId('offer-cover'));
      expect(cover).toHaveAttribute('data-cover-type', 'bakery');
      expect(bag.querySelector('img')).toBeNull();
    });

    it("a bag with no photo shows the shop's photo, still with the bag's alt and the reminder", async () => {
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([myEstablishment({ images: [SHOP_PHOTO] })]),
      );
      renderCard([BAG]);
      const bag = await row();
      expect(within(bag).getByRole('img', { name: 'Photo of Panier du soir' })).toHaveAttribute(
        'src',
        SHOP_PHOTO,
      );
      expect(within(bag).getByText(copy.photoReminder)).toBeInTheDocument();
    });

    it("a bag photo that does not load shows the shop's photo, and a broken one of those the cover", async () => {
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([myEstablishment({ images: [SHOP_PHOTO] })]),
      );
      renderCard([{ ...BAG, image: PHOTO }]);
      const bag = await row();
      fireEvent.error(within(bag).getByRole('img', { name: 'Photo of Panier du soir' }));
      const shopPhoto = within(bag).getByRole('img', { name: 'Photo of Panier du soir' });
      expect(shopPhoto).toHaveAttribute('src', SHOP_PHOTO);
      fireEvent.error(shopPhoto);
      expect(within(bag).getByRole('img', { name: 'Boulangerie A' })).toBe(
        within(bag).getByTestId('offer-cover'),
      );
    });

    it.each(['fr', 'ar'] as const)('the photo and the reminder read in %s', async locale => {
      const words = MESSAGES[locale].dashboard.dailyBags;
      renderCard(
        [BAG, { ...BAG, listingId: 'listing-2', name: 'Panier du midi', image: PHOTO }],
        locale,
      );
      const withPhoto = (await screen.findByText('Panier du midi')).closest('li') as HTMLElement;
      expect(
        within(withPhoto).getByRole('img', {
          name: words.photoAlt.replace('{name}', 'Panier du midi'),
        }),
      ).toBeInTheDocument();
      const without = (await row()) as HTMLElement;
      // No bag photo, no shop photo: the cover, named by the shop in every language.
      expect(within(without).getByRole('img', { name: 'Boulangerie A' })).toBe(
        within(without).getByTestId('offer-cover'),
      );
      expect(within(without).getByText(words.photoReminder)).toBeInTheDocument();
      expect(within(without).getByRole('link', { name: words.addPhoto })).toBeInTheDocument();
    });
  });
});
