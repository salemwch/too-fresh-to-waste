import { CycleStatus, DEFAULT_SEASON_MINIMUM_BAGS } from '@foodwaste/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { CycleFormDialog, type CycleFormSubmission } from '../CycleFormDialog';
import { WithPrizeImageSettings, prizeImageQueryClient } from '../__testing__/prize-image-settings';

import type { VotingCycleRow } from '@/types/voting';

/**
 * The season form: its half-year, its auto mode and the fields a season's
 * status locks.
 *
 * A season is one fixed half-year, from midnight to midnight in Tunis; the
 * server refuses any other dates (`VOTING_SEASON_NOT_HALF_YEAR`). The admin
 * picks the current half-year or one of the next three, and the form sends that
 * half-year's two instants exactly. A season stored before half-years keeps
 * its dates: the form shows them and sends none unless a half-year is picked.
 *
 * `VotingService.updateCycle` refuses (FIELD_LOCKED_AFTER_ACTIVATION) prizes,
 * minimumBags, seasonBagTarget and cycleStartDate once a season is ACTIVE, and
 * cycleEndDate and recipientCount too once voting opens. The form sends only
 * what the admin changed, never a locked field, and disables the locked inputs
 * with a notice saying why. Auto mode is never locked.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const form = en.adminVoting.form;

/** 22 November 2026 in Tunis: the second half of 2026 is running. */
const NOW = new Date('2026-11-22T10:00:00.000Z');

/** Midnight in Tunis (UTC+1, no summer time) on 1 January / 1 July. */
const H1_2026 = { start: '2025-12-31T23:00:00.000Z', end: '2026-06-30T23:00:00.000Z' };
const H2_2026 = { start: '2026-06-30T23:00:00.000Z', end: '2026-12-31T23:00:00.000Z' };
const H1_2027 = { start: '2026-12-31T23:00:00.000Z', end: '2027-06-30T23:00:00.000Z' };

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

const cycle = (over: Partial<VotingCycleRow> = {}): VotingCycleRow => ({
  _id: 'c1',
  name: 'Summer 2026',
  status: CycleStatus.ACTIVE,
  cycleNumber: 4,
  cycleStartDate: H2_2026.start,
  cycleEndDate: H2_2026.end,
  seasonBagTarget: 30000,
  seasonBagProgress: 120,
  minimumBags: 25,
  recipientCount: 3,
  discountPercent: 20,
  autoNextSeason: true,
  prizes: [
    {
      _id: 'p1',
      name: 'Scooter',
      nameI18n: { fr: 'Trottinette', ar: 'سكوتر' },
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

/** A season stored before half-years: 1 November 2026 to 31 January 2027. */
const legacy = (over: Partial<VotingCycleRow> = {}): VotingCycleRow =>
  cycle({
    cycleStartDate: '2026-11-01T00:00:00.000Z',
    cycleEndDate: '2027-01-31T00:00:00.000Z',
    ...over,
  });

/** Mounted already open on the cycle: the form must show it from the first render. */
function renderOpen(editingCycle: VotingCycleRow | null, locale: Locale = 'en') {
  const onSubmit = jest.fn<void, [CycleFormSubmission]>();
  const onOpenChange = jest.fn<void, [boolean]>();
  render(
    <WithPrizeImageSettings client={prizeImageQueryClient()}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <CycleFormDialog
          open
          onOpenChange={onOpenChange}
          editingCycle={editingCycle}
          onSubmit={onSubmit}
          isSubmitting={false}
        />
      </NextIntlClientProvider>
    </WithPrizeImageSettings>,
  );
  const t = MESSAGES[locale].adminVoting.form;
  const field = (label: string) =>
    screen.getByLabelText(new RegExp(label.replace(/[()]/g, '\\$&'))) as HTMLInputElement;
  const inputs = {
    name: screen.getByPlaceholderText(t.namePlaceholder) as HTMLInputElement,
    halfYear: screen.getByRole('combobox', { name: `${t.halfYear} *` }) as HTMLSelectElement,
    goal: field(t.communityGoal),
    minBags: field(t.minBags),
    recipients: field(t.recipients),
    discount: field(t.discountPercent),
  };
  const autoMode = screen.getByRole('switch', { name: t.autoNextSeason });
  const submit = () => fireEvent.submit(inputs.name.closest('form') as HTMLFormElement);
  return { inputs, autoMode, submit, onSubmit, onOpenChange };
}

const set = (input: HTMLInputElement | HTMLSelectElement, value: string) =>
  fireEvent.change(input, { target: { value } });

/** The visible text of each half-year option. */
const optionLabels = (select: HTMLSelectElement) =>
  Array.from(select.options).map(option => option.textContent);

describe('CycleFormDialog - mounted already open', () => {
  it('shows the cycle it was opened on, not the defaults', () => {
    const { inputs, autoMode } = renderOpen(cycle({ autoNextSeason: false }));

    expect(inputs.name.value).toBe('Summer 2026');
    expect(inputs.halfYear.value).toBe(H2_2026.start);
    expect(inputs.minBags.value).toBe('25');
    expect(inputs.recipients.value).toBe('3');
    expect(inputs.discount.value).toBe('20');
    expect(autoMode).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByDisplayValue('Scooter')).toBeInTheDocument();
  });

  it('shows the defaults for a new cycle, auto mode on and no half-year picked', () => {
    const { inputs, autoMode } = renderOpen(null);

    expect(inputs.name.value).toBe('');
    expect(inputs.halfYear.value).toBe('');
    expect(inputs.halfYear).toBeRequired();
    expect(autoMode).toHaveAttribute('aria-checked', 'true');
    expect(inputs.discount.value).toBe('10');
    expect(inputs.minBags.value).toBe(String(DEFAULT_SEASON_MINIMUM_BAGS));
    expect(inputs.minBags.value).toBe('18');
  });

  it('shows the default bag bar for a legacy cycle stored without one', () => {
    const { minimumBags: _dropped, ...noBar } = cycle();

    const { inputs } = renderOpen(noBar);

    expect(inputs.minBags.value).toBe('18');
  });

  it('reads a season stored without auto mode as on, the server default', () => {
    const { autoNextSeason: _dropped, ...noSwitch } = cycle({ status: CycleStatus.DRAFT });

    const { autoMode } = renderOpen(noSwitch);

    expect(autoMode).toHaveAttribute('aria-checked', 'true');
  });
});

describe('CycleFormDialog - the half-year picker', () => {
  it('offers the current half-year and the next three, in Tunis days', () => {
    const { inputs } = renderOpen(null);

    expect(optionLabels(inputs.halfYear)).toEqual([
      form.halfYearPlaceholder,
      'Jul 1 - Dec 31, 2026 (current)',
      'Jan 1 - Jun 30, 2027',
      'Jul 1 - Dec 31, 2027',
      'Jan 1 - Jun 30, 2028',
    ]);
  });

  it.each<Locale>(['fr', 'ar'])('labels the half-years in %s', locale => {
    const { inputs } = renderOpen(null, locale);

    const t = MESSAGES[locale].adminVoting.form;
    const labels = optionLabels(inputs.halfYear);
    expect(labels[0]).toBe(t.halfYearPlaceholder);
    expect(labels[1]).toMatch(
      new RegExp(`${t.halfYearCurrent.replace('{range}', '.+').replace(/[()]/g, '\\$&')}$`),
    );
    expect(screen.getByText(t.halfYearHelp)).toBeInTheDocument();
  });

  it('creates a season with exactly the half-year instants', () => {
    const { inputs, submit, onSubmit } = renderOpen(null);

    set(inputs.name, 'Winter');
    set(inputs.halfYear, H1_2027.start);
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submission = onSubmit.mock.calls[0]![0];
    expect(submission.mode).toBe('create');
    expect(submission.payload.cycleStartDate).toBe('2026-12-31T23:00:00.000Z');
    expect(submission.payload.cycleEndDate).toBe('2027-06-30T23:00:00.000Z');
    expect(submission.payload).toEqual(
      expect.objectContaining({
        name: 'Winter',
        seasonBagTarget: 30000,
        minimumBags: 18,
        recipientCount: 5,
      }),
    );
    // Untouched: the server's defaults (10 %, auto mode on) apply.
    expect(submission.payload).not.toHaveProperty('discountPercent');
    expect(submission.payload).not.toHaveProperty('autoNextSeason');
    expect(submission.payload.prizes).toHaveLength(5);
  });

  it('creates a season in the half-year already running, dated from its start', () => {
    const { inputs, submit, onSubmit } = renderOpen(null);

    set(inputs.name, 'Late start');
    set(inputs.halfYear, H2_2026.start);
    submit();

    expect(onSubmit.mock.calls[0]![0].payload).toEqual(
      expect.objectContaining({
        cycleStartDate: H2_2026.start,
        cycleEndDate: H2_2026.end,
      }),
    );
  });

  it('sends auto mode off when the admin turned it off', () => {
    const { inputs, autoMode, submit, onSubmit } = renderOpen(null);

    set(inputs.name, 'Winter');
    set(inputs.halfYear, H1_2027.start);
    fireEvent.click(autoMode);
    submit();

    expect(autoMode).toHaveAttribute('aria-checked', 'false');
    expect(onSubmit.mock.calls[0]![0].payload).toEqual(
      expect.objectContaining({ autoNextSeason: false }),
    );
  });

  it('sends nothing for a new season with no half-year picked', () => {
    const { inputs, submit, onSubmit } = renderOpen(null);

    set(inputs.name, 'Winter');
    submit();

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("offers a closed season's own half-year, though it is over", () => {
    const { inputs } = renderOpen(
      cycle({
        status: CycleStatus.COMPLETED,
        cycleStartDate: H1_2026.start,
        cycleEndDate: H1_2026.end,
      }),
    );

    expect(inputs.halfYear.value).toBe(H1_2026.start);
    expect(optionLabels(inputs.halfYear)[1]).toBe('Jan 1 - Jun 30, 2026');
    expect(inputs.halfYear).toBeDisabled();
  });
});

describe('CycleFormDialog - a season stored before half-years', () => {
  it('shows its own dates and sends none when another field changes', () => {
    const { inputs, submit, onSubmit } = renderOpen(legacy({ status: CycleStatus.DRAFT }));

    expect(inputs.halfYear.value).toBe('');
    expect(inputs.halfYear).not.toBeRequired();
    expect(optionLabels(inputs.halfYear)[0]).toBe(
      form.keepStoredDates.replace('{range}', 'Nov 1, 2026 - Jan 31, 2027'),
    );
    expect(screen.getByText(form.storedDatesHelp)).toBeInTheDocument();

    set(inputs.name, 'Renamed');
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { name: 'Renamed' },
    });
  });

  it('sends the half-year the admin picks in place of its dates', () => {
    const { inputs, submit, onSubmit } = renderOpen(legacy({ status: CycleStatus.DRAFT }));

    set(inputs.halfYear, H1_2027.start);
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { cycleStartDate: H1_2027.start, cycleEndDate: H1_2027.end },
    });
  });

  it('sends no request when nothing changed', () => {
    const { submit, onSubmit, onOpenChange } = renderOpen(legacy());

    submit();

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('CycleFormDialog - editing an ACTIVE season', () => {
  it('sends the discount alone when only the discount changed', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle());

    set(inputs.discount, '15');
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { discountPercent: 15 },
    });
  });

  it('sends the name, recipients and auto mode it may still change, and nothing else', () => {
    const { inputs, autoMode, submit, onSubmit } = renderOpen(cycle());

    set(inputs.name, 'Summer 2026 extended');
    set(inputs.recipients, '4');
    fireEvent.click(autoMode);
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { name: 'Summer 2026 extended', recipientCount: 4, autoNextSeason: false },
    });
  });

  it('disables the half-year, goal, minimum bags and prizes, and says why', () => {
    const { inputs, autoMode } = renderOpen(cycle());

    const notice = screen.getByText(
      form.lockedNoticeActive.replace('{status}', en.adminVoting.status.active),
    );
    for (const locked of [inputs.goal, inputs.minBags]) {
      expect(locked).toBeDisabled();
      expect(locked).toHaveAttribute('aria-describedby', notice.id);
    }
    expect(inputs.halfYear).toBeDisabled();
    expect(inputs.halfYear.getAttribute('aria-describedby')?.split(' ')).toContain(notice.id);
    expect(screen.getByDisplayValue('Scooter')).toBeDisabled();
    for (const open of [inputs.name, inputs.recipients, inputs.discount]) {
      expect(open).toBeEnabled();
      expect(open).not.toHaveAttribute('aria-describedby');
    }
    expect(autoMode).toBeEnabled();
  });

  it('never sends a locked field, even one changed under its disabled input', () => {
    // Not reachable by clicking (the inputs are disabled); a change event can
    // still reach them, and the server would refuse the whole save for it.
    const { inputs, submit, onSubmit } = renderOpen(cycle());

    set(inputs.minBags, '99');
    set(inputs.halfYear, H1_2027.start);
    set(inputs.discount, '15');
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { discountPercent: 15 },
    });
  });

  it('sends no request when nothing changed, and closes', () => {
    const { submit, onSubmit, onOpenChange } = renderOpen(cycle());

    submit();

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each<Locale>(['en', 'fr', 'ar'])('explains the lock in %s', locale => {
    renderOpen(cycle(), locale);

    const messages = MESSAGES[locale].adminVoting;
    expect(
      screen.getByText(
        messages.form.lockedNoticeActive.replace('{status}', messages.status.active),
      ),
    ).toBeInTheDocument();
  });
});

describe('CycleFormDialog - editing once voting has opened', () => {
  it('also locks the recipients, and still sends a changed discount', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle({ status: CycleStatus.BALLOT_OPEN }));

    expect(inputs.halfYear).toBeDisabled();
    expect(inputs.recipients).toBeDisabled();
    expect(inputs.discount).toBeEnabled();
    expect(
      screen.getByText(
        form.lockedNoticeClosed.replace('{status}', en.adminVoting.status.ballot_open),
      ),
    ).toBeInTheDocument();

    set(inputs.discount, '30');
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { discountPercent: 30 },
    });
  });

  it.each<Locale>(['fr', 'ar'])('explains the lock in %s', locale => {
    renderOpen(cycle({ status: CycleStatus.TALLYING }), locale);

    const messages = MESSAGES[locale].adminVoting;
    expect(
      screen.getByText(
        messages.form.lockedNoticeClosed.replace('{status}', messages.status.tallying),
      ),
    ).toBeInTheDocument();
  });
});

describe('CycleFormDialog - auto mode is never locked', () => {
  it.each([
    CycleStatus.DRAFT,
    CycleStatus.ACTIVE,
    CycleStatus.BALLOT_OPEN,
    CycleStatus.TALLYING,
    CycleStatus.COMPLETED,
    CycleStatus.EXPIRED,
    CycleStatus.ARCHIVED,
  ])('turns it off for a %s season', status => {
    const { autoMode, submit, onSubmit } = renderOpen(cycle({ status }));

    expect(autoMode).toBeEnabled();
    fireEvent.click(autoMode);
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { autoNextSeason: false },
    });
  });

  it('turns it back on for a closed season', () => {
    const { autoMode, submit, onSubmit } = renderOpen(
      cycle({ status: CycleStatus.COMPLETED, autoNextSeason: false }),
    );

    fireEvent.click(autoMode);
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: { autoNextSeason: true },
    });
  });
});

describe('CycleFormDialog - editing a DRAFT', () => {
  it('locks nothing and shows no notice', () => {
    const { inputs } = renderOpen(cycle({ status: CycleStatus.DRAFT }));

    for (const input of Object.values(inputs)) {
      expect(input).toBeEnabled();
    }
    expect(screen.queryByText(/^This cycle is/)).not.toBeInTheDocument();
  });

  it('sends a changed threshold, half-year and prize, keeping the prize translations', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle({ status: CycleStatus.DRAFT }));

    set(inputs.minBags, '40');
    set(inputs.halfYear, H1_2027.start);
    set(
      screen.getAllByPlaceholderText(en.adminVoting.prizes.namePlaceholder)[1] as HTMLInputElement,
      'Tablet',
    );
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: {
        cycleStartDate: '2026-12-31T23:00:00.000Z',
        cycleEndDate: '2027-06-30T23:00:00.000Z',
        minimumBags: 40,
        prizes: [
          {
            name: 'Scooter',
            nameI18n: { fr: 'Trottinette', ar: 'سكوتر' },
            description: 'A scooter',
            category: 'ELECTRIC_SCOOTER',
            value: '1',
          },
          { name: 'Tablet', description: 'A phone', category: 'PHONE', value: '2' },
        ],
      },
    });
  });
});
