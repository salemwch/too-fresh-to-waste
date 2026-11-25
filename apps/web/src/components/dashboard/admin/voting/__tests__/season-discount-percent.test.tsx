import {
  CycleStatus,
  MAX_SEASON_DISCOUNT_PERCENT,
  MIN_SEASON_DISCOUNT_PERCENT,
} from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { CycleFormDialog, type CycleFormSubmission } from '../CycleFormDialog';
import { VotingDashboard } from '../VotingDashboard';
import { WithPrizeImageSettings, prizeImageQueryClient } from '../__testing__/prize-image-settings';

import type { CreateCyclePayload, UpdateCyclePayload, VotingCycleRow } from '@/types/voting';

/**
 * The season discount percent on the admin pages: the form that sets it and
 * the dashboard that states it.
 *
 * The percent is the admin's, per season. A cycle from an API older than the
 * field has none and reads as 10, the percent every season ran at before, and
 * an untouched form never sends it: the server refuses a change once the
 * season has a discount claim, and an older API refuses the field itself. An
 * edit that changes nothing sends no request at all.
 */

jest.mock('@/services/voting.service', () => ({ votingAdminService: {} }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const cycle = (over: Partial<VotingCycleRow> = {}): VotingCycleRow => ({
  _id: 'c1',
  name: 'Summer 2026',
  status: CycleStatus.DRAFT,
  cycleNumber: 4,
  cycleStartDate: '2026-11-01T00:00:00.000Z',
  cycleEndDate: '2027-01-31T00:00:00.000Z',
  seasonBagTarget: 30000,
  seasonBagProgress: 0,
  minimumBags: 25,
  recipientCount: 3,
  prizes: [
    {
      _id: 'p1',
      name: 'Scooter',
      description: 'A scooter',
      category: 'ELECTRIC_SCOOTER',
      value: '1',
    },
    { _id: 'p2', name: 'Phone', description: 'A phone', category: 'PHONE', value: '2' },
  ],
  winner: null,
  ballotOpensAt: null,
  ballotClosesAt: null,
  snapshotReady: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...over,
});

/**
 * Mounted closed, then opened on a cycle, the way the admin page does it: the
 * dialog loads the cycle into the form when the cycle or open state changes.
 */
function renderForm(editingCycle: VotingCycleRow | null, locale: Locale = 'en') {
  const onSubmit = jest.fn<void, [CycleFormSubmission]>();
  const client = prizeImageQueryClient();
  const dialog = (open: boolean, row: VotingCycleRow | null) => (
    <WithPrizeImageSettings client={client}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <CycleFormDialog
          open={open}
          onOpenChange={jest.fn()}
          editingCycle={row}
          onSubmit={onSubmit}
          isSubmitting={false}
        />
      </NextIntlClientProvider>
    </WithPrizeImageSettings>
  );
  const { rerender } = render(dialog(false, null));
  rerender(dialog(true, editingCycle));
  if (!editingCycle) {
    // A new season needs its half-year before the form can build a payload:
    // the first one offered (option 0 is the placeholder).
    const halfYear = screen.getByRole('combobox', {
      name: `${MESSAGES[locale].adminVoting.form.halfYear} *`,
    }) as HTMLSelectElement;
    fireEvent.change(halfYear, { target: { value: halfYear.options[1]!.value } });
  }
  const input = screen.getByLabelText(
    new RegExp(MESSAGES[locale].adminVoting.form.discountPercent.replace(/[()]/g, '\\$&')),
  ) as HTMLInputElement;
  /** The payload sent, or undefined when the form sent nothing. */
  const submit = (): CreateCyclePayload | UpdateCyclePayload | undefined => {
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(onSubmit.mock.calls.length).toBeLessThanOrEqual(1);
    return onSubmit.mock.calls[0]?.[0].payload;
  };
  return { input, submit };
}

describe('CycleFormDialog - the discount percent', () => {
  it('opens a season stored before the field at 10, and does not send it untouched', () => {
    const { input, submit } = renderForm(cycle());

    expect(input.value).toBe('10');
    expect(submit()).toBeUndefined();
  });

  it('opens a season at the percent it was set to', () => {
    const { input, submit } = renderForm(cycle({ discountPercent: 20 }));

    expect(input.value).toBe('20');
    expect(submit()).toBeUndefined();
  });

  it('sends the percent the admin changed it to', () => {
    const { input, submit } = renderForm(cycle({ discountPercent: 20 }));

    fireEvent.change(input, { target: { value: '15' } });

    expect(submit()?.discountPercent).toBe(15);
  });

  it('starts a new season at 10 and sends a changed percent', () => {
    const { input, submit } = renderForm(null);
    expect(input.value).toBe('10');

    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.change(screen.getByPlaceholderText(en.adminVoting.form.namePlaceholder), {
      target: { value: 'Winter' },
    });

    expect(submit()?.discountPercent).toBe(25);
  });

  it('bounds the input to a whole percent within the shared season range', () => {
    const { input } = renderForm(null);

    expect(input).toHaveAttribute('min', String(MIN_SEASON_DISCOUNT_PERCENT));
    expect(input).toHaveAttribute('max', String(MAX_SEASON_DISCOUNT_PERCENT));
    expect(input).toHaveAttribute('step', '1');
    expect(input).toBeRequired();
  });

  it.each<Locale>(['fr', 'ar'])('labels the field in %s', locale => {
    const { input } = renderForm(cycle(), locale);

    expect(input).toBeInTheDocument();
    expect(screen.getByText(MESSAGES[locale].adminVoting.form.discountPercentHelp)).toBeTruthy();
  });
});

describe('VotingDashboard - the discount percent', () => {
  const renderDashboard = (row: VotingCycleRow, locale: Locale = 'en') =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
          <VotingDashboard cycle={row} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

  const note = (locale: Locale, percent: number): string =>
    MESSAGES[locale].adminVoting.live.discountNote.replace('{percent}', String(percent));

  it.each<Locale>(['en', 'fr', 'ar'])('states the season percent in %s', locale => {
    renderDashboard(cycle({ status: CycleStatus.ACTIVE, discountPercent: 15 }), locale);

    expect(screen.getByText(note(locale, 15))).toBeInTheDocument();
  });

  it.each([
    ['absent (an older API)', undefined],
    ['malformed', 0],
  ])('states 10 when the percent is %s', (_label, percent) => {
    const row = cycle({ status: CycleStatus.ACTIVE });
    if (percent !== undefined) {
      row.discountPercent = percent;
    }

    renderDashboard(row);

    expect(screen.getByText(note('en', 10))).toBeInTheDocument();
  });
});
