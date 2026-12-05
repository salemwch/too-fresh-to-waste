import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import { browserIn } from '@/test-support/browser-zone';

import { ReactivateModal } from '../reactivate-modal';
import { OneOffOfferPanel } from '../one-off-offer-panel';

import type { CreateOneOffOfferPayload, ReactivateOfferPayload } from '@/types/dashboard';

/**
 * The reactivate dialog and the create panel send Tunisia wall times with
 * `timezone: 'Africa/Tunis'`, read on the Tunisia clock, whatever the
 * browser's zone. They used to read today and now from the browser's local
 * fields and send the browser's zone, so a merchant whose laptop was not on
 * Tunis time published for the wrong day or hour.
 *
 * The browser is made to report New York, and Jest runs on UTC
 * (`global-setup-tz.js`): neither is Tunis.
 */

const mockCreate = jest.fn();
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishment: () => ({
    // An approved shop on a running plan: "Publish now" is open.
    data: { _id: 'est-1', name: 'Boulangerie A', status: 'active', subscriptionStatus: 'paid' },
    isLoading: false,
  }),
  useCreateOneOffOffer: () => ({ mutateAsync: mockCreate, isPending: false }),
}));
jest.mock('../price-guidance', () => ({ PriceGuidance: () => null }));

const s = en.dashboard.merchantOffers;
const bag = en.dashboard.surpriseBag;

const realResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({});
  jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...realResolvedOptions.call(this), timeZone: 'America/New_York' };
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** The clock at an instant, with timers still running so the UI can settle. */
function clockAt(iso: string): void {
  jest.useFakeTimers({ now: new Date(iso), advanceTimers: true });
}

function Reactivate({ onConfirm }: { onConfirm: (p: ReactivateOfferPayload) => void }) {
  return (
    <ReactivateModal
      offer={{
        id: 'offer-1',
        title: 'Panier du jour',
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        totalQuantity: 5,
        pickupTimeSlots: [{ startTime: '12:00', endTime: '14:00' }],
      }}
      isPending={false}
      onClose={() => undefined}
      onConfirm={onConfirm}
    />
  );
}

function renderWithIntl(ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe('the reactivate dialog', () => {
  it('the browser really reports another zone', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/New_York');
  });

  it('at 00:30 in Tunis (still the day before in New York and UTC) publishes for the Tunisia day', () => {
    clockAt('2026-03-10T23:30:00.000Z');
    const onConfirm = jest.fn();
    renderWithIntl(<Reactivate onConfirm={onConfirm} />);

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: s.reactivate }));

    const payload = onConfirm.mock.calls[0]?.[0] as ReactivateOfferPayload;
    expect(payload.availableFrom).toBe('2026-03-10T23:30:00.000Z'); // "right now", the instant
    expect(payload.availableUntil).toBe('2026-03-11T14:00:00');
    expect(payload.pickupTimeSlots).toEqual([{ startTime: '00:30', endTime: '14:00' }]);
    expect(payload.timezone).toBe('Africa/Tunis');
    expect(payload.isPickupToday).toBe(true);
  });

  it('tomorrow is the day after the Tunisia day, as a wall time with no offset', () => {
    clockAt('2026-03-10T23:30:00.000Z');
    const onConfirm = jest.fn();
    renderWithIntl(<Reactivate onConfirm={onConfirm} />);
    const dialog = screen.getByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: s.tomorrow }));
    fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(s.presetLunch) }));
    fireEvent.click(within(dialog).getByRole('button', { name: s.reactivate }));

    const payload = onConfirm.mock.calls[0]?.[0] as ReactivateOfferPayload;
    expect(payload.availableFrom).toBe('2026-03-12T12:00:00');
    expect(payload.availableUntil).toBe('2026-03-12T14:00:00');
    expect(payload.timezone).toBe('Africa/Tunis');
  });

  it('a closing time already passed in Tunis is refused, though the browser clock is an hour behind', () => {
    // 13:30 in Tunis, 12:30 UTC: 13:00 has passed in Tunis only.
    clockAt('2026-03-10T12:30:00.000Z');
    renderWithIntl(<Reactivate onConfirm={jest.fn()} />);
    const dialog = screen.getByRole('dialog');

    fireEvent.change(within(dialog).getAllByRole('combobox')[1] as HTMLElement, {
      target: { value: '13:00' },
    });

    expect(within(dialog).getByText(s.untilInPast)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: s.reactivate })).toBeDisabled();
  });
});

describe('the create panel', () => {
  function renderPanel() {
    renderWithIntl(<OneOffOfferPanel open onClose={() => undefined} />);
  }

  it('publishes the lunch preset for the Tunisia day at 00:30 in Tunis', async () => {
    clockAt('2026-03-10T23:30:00.000Z');
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: bag.publishNow }));

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const { payload } = mockCreate.mock.calls[0]?.[0] as { payload: CreateOneOffOfferPayload };
    expect(payload.availableFrom).toBe('2026-03-11T12:00:00');
    expect(payload.availableUntil).toBe('2026-03-11T14:00:00');
    expect(payload.timezone).toBe('Africa/Tunis');
  });

  it('"right now" is the instant, and its slot starts at the Tunisia time', async () => {
    clockAt('2026-03-10T09:05:00.000Z'); // 10:05 in Tunis
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: bag.customRange }));
    fireEvent.change(screen.getByRole('combobox', { name: bag.fromLabel }), {
      target: { value: 'now' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: bag.untilLabel }), {
      target: { value: '00:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: bag.publishNow }));

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const { payload } = mockCreate.mock.calls[0]?.[0] as { payload: CreateOneOffOfferPayload };
    expect(payload.availableFrom).toBe('2026-03-10T09:05:00.000Z');
    expect(payload.availableUntil).toBe('2026-03-11T00:00:00'); // midnight closes the next day
    expect(payload.pickupTimeSlots).toEqual([{ startTime: '10:05', endTime: '00:00' }]);
  });
});

/**
 * Today's From marks are the ones still ahead on the Tunisia clock, with each
 * form's buffer (30 minutes in the reactivate dialog, 10 in the create panel),
 * whatever the browser's own clock says. Each instant below is one where the
 * browser's clock and Tunisia's do not agree, down to the calendar day.
 */
describe.each([
  {
    zone: 'America/New_York',
    // 22:00 on the 10th in New York, 03:00 on the 11th in Tunis.
    instant: '2026-03-11T02:00:00.000Z',
    dialogFirst: '04:00',
    dialogCount: 40,
    panelFirst: '03:30',
    panelCount: 41,
  },
  {
    zone: 'Asia/Tokyo',
    // 01:00 on the 11th in Tokyo, 17:00 on the 10th in Tunis.
    instant: '2026-03-10T16:00:00.000Z',
    dialogFirst: '18:00',
    dialogCount: 12,
    panelFirst: '17:30',
    panelCount: 13,
  },
])('From marks today with the browser in $zone', c => {
  beforeEach(() => {
    browserIn(c.zone);
    clockAt(c.instant);
  });

  const marksOf = (select: HTMLElement): string[] =>
    within(select)
      .getAllByRole('option')
      .map(o => (o as HTMLOptionElement).value)
      .filter(v => v !== 'now');

  it('the browser really reads its clock in that zone', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(c.zone);
    const tunisHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Africa/Tunis',
        hour: 'numeric',
        hourCycle: 'h23',
      }).format(new Date()),
    );
    expect(new Date().getHours()).not.toBe(tunisHour);
  });

  it('the reactivate dialog offers the marks more than 30 minutes ahead in Tunis', () => {
    renderWithIntl(<Reactivate onConfirm={jest.fn()} />);
    const from = within(screen.getByRole('dialog')).getAllByRole('combobox')[0] as HTMLElement;

    const marks = marksOf(from);
    expect(marks[0]).toBe(c.dialogFirst);
    expect(marks).toHaveLength(c.dialogCount);
    expect(marks[marks.length - 1]).toBe('23:30');
  });

  it('the create panel offers the marks more than 10 minutes ahead in Tunis', () => {
    renderWithIntl(<OneOffOfferPanel open onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: bag.customRange }));

    const marks = marksOf(screen.getByRole('combobox', { name: bag.fromLabel }));
    expect(marks[0]).toBe(c.panelFirst);
    expect(marks).toHaveLength(c.panelCount);
  });
});
