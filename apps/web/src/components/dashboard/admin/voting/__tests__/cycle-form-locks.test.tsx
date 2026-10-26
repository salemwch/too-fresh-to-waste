import { CycleStatus, DEFAULT_SEASON_MINIMUM_BAGS } from '@foodwaste/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { CycleFormDialog, type CycleFormSubmission } from '../CycleFormDialog';

import type { VotingCycleRow } from '@/types/voting';

/**
 * Editing a season the server has already locked parts of.
 *
 * `VotingService.updateCycle` refuses (FIELD_LOCKED_AFTER_ACTIVATION) any of
 * prizes, minimumBags, seasonBagTarget and cycleStartDate once a season is
 * ACTIVE, and cycleEndDate and recipientCount too once voting opens. The form
 * used to send every field on every edit, so an ACTIVE season could not be
 * changed at all, its discount included. It now sends only what the admin
 * changed, never a locked field, and disables the locked inputs with a notice
 * saying why.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const form = en.adminVoting.form;

const cycle = (over: Partial<VotingCycleRow> = {}): VotingCycleRow => ({
  _id: 'c1',
  name: 'Summer 2026',
  status: CycleStatus.ACTIVE,
  cycleNumber: 4,
  cycleStartDate: '2026-11-01T00:00:00.000Z',
  cycleEndDate: '2027-01-31T00:00:00.000Z',
  seasonBagTarget: 30000,
  seasonBagProgress: 120,
  minimumBags: 25,
  recipientCount: 3,
  discountPercent: 20,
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

/** Mounted already open on the cycle: the form must show it from the first render. */
function renderOpen(editingCycle: VotingCycleRow | null, locale: Locale = 'en') {
  const onSubmit = jest.fn<void, [CycleFormSubmission]>();
  const onOpenChange = jest.fn<void, [boolean]>();
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <CycleFormDialog
        open
        onOpenChange={onOpenChange}
        editingCycle={editingCycle}
        onSubmit={onSubmit}
        isSubmitting={false}
      />
    </NextIntlClientProvider>,
  );
  const t = MESSAGES[locale].adminVoting.form;
  const field = (label: string) =>
    screen.getByLabelText(new RegExp(label.replace(/[()]/g, '\\$&'))) as HTMLInputElement;
  const inputs = {
    name: screen.getByPlaceholderText(t.namePlaceholder) as HTMLInputElement,
    startDate: field(t.startDate),
    endDate: field(t.endDate),
    goal: field(t.communityGoal),
    minBags: field(t.minBags),
    recipients: field(t.recipients),
    discount: field(t.discountPercent),
  };
  const submit = () => fireEvent.submit(inputs.name.closest('form') as HTMLFormElement);
  return { inputs, submit, onSubmit, onOpenChange };
}

const set = (input: HTMLInputElement, value: string) =>
  fireEvent.change(input, { target: { value } });

describe('CycleFormDialog - mounted already open', () => {
  it('shows the cycle it was opened on, not the defaults', () => {
    const { inputs } = renderOpen(cycle());

    expect(inputs.name.value).toBe('Summer 2026');
    expect(inputs.startDate.value).toBe('2026-11-01');
    expect(inputs.endDate.value).toBe('2027-01-31');
    expect(inputs.minBags.value).toBe('25');
    expect(inputs.recipients.value).toBe('3');
    expect(inputs.discount.value).toBe('20');
    expect(screen.getByDisplayValue('Scooter')).toBeInTheDocument();
  });

  it('shows the defaults for a new cycle', () => {
    const { inputs } = renderOpen(null);

    expect(inputs.name.value).toBe('');
    expect(inputs.discount.value).toBe('10');
    expect(inputs.minBags.value).toBe(String(DEFAULT_SEASON_MINIMUM_BAGS));
    expect(inputs.minBags.value).toBe('18');
  });

  it('shows the default bag bar for a legacy cycle stored without one', () => {
    const { minimumBags: _dropped, ...legacy } = cycle();

    const { inputs } = renderOpen(legacy);

    expect(inputs.minBags.value).toBe('18');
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

  it('sends the name, end date and recipients it may still change, and nothing else', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle());

    set(inputs.name, 'Summer 2026 extended');
    set(inputs.endDate, '2027-02-28');
    set(inputs.recipients, '4');
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: {
        name: 'Summer 2026 extended',
        cycleEndDate: new Date('2027-02-28').toISOString(),
        recipientCount: 4,
      },
    });
  });

  it('disables the start date, goal, minimum bags and prizes, and says why', () => {
    const { inputs } = renderOpen(cycle());

    const notice = screen.getByText(
      form.lockedNoticeActive.replace('{status}', en.adminVoting.status.active),
    );
    for (const locked of [inputs.startDate, inputs.goal, inputs.minBags]) {
      expect(locked).toBeDisabled();
      expect(locked).toHaveAttribute('aria-describedby', notice.id);
    }
    expect(screen.getByDisplayValue('Scooter')).toBeDisabled();
    for (const open of [inputs.name, inputs.endDate, inputs.recipients, inputs.discount]) {
      expect(open).toBeEnabled();
      expect(open).not.toHaveAttribute('aria-describedby');
    }
  });

  it('never sends a locked field, even one changed under its disabled input', () => {
    // Not reachable by clicking (the inputs are disabled); a change event can
    // still reach them, and the server would refuse the whole save for it.
    const { inputs, submit, onSubmit } = renderOpen(cycle());

    set(inputs.minBags, '99');
    set(inputs.startDate, '2026-12-01');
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
  it('also locks the end date and recipients, and still sends a changed discount', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle({ status: CycleStatus.BALLOT_OPEN }));

    expect(inputs.endDate).toBeDisabled();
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

describe('CycleFormDialog - editing a DRAFT', () => {
  it('locks nothing and shows no notice', () => {
    const { inputs } = renderOpen(cycle({ status: CycleStatus.DRAFT }));

    for (const input of Object.values(inputs)) {
      expect(input).toBeEnabled();
    }
    expect(screen.queryByText(/^This cycle is/)).not.toBeInTheDocument();
  });

  it('sends a changed threshold, start date and prize, keeping the prize translations', () => {
    const { inputs, submit, onSubmit } = renderOpen(cycle({ status: CycleStatus.DRAFT }));

    set(inputs.minBags, '40');
    set(inputs.startDate, '2026-11-15');
    set(
      screen.getAllByPlaceholderText(en.adminVoting.prizes.namePlaceholder)[1] as HTMLInputElement,
      'Tablet',
    );
    submit();

    expect(onSubmit).toHaveBeenCalledWith({
      mode: 'update',
      cycleId: 'c1',
      payload: {
        cycleStartDate: new Date('2026-11-15').toISOString(),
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

describe('CycleFormDialog - creating a season', () => {
  it('sends every field, as before', () => {
    const { inputs, submit, onSubmit } = renderOpen(null);

    set(inputs.name, 'Winter');
    set(inputs.startDate, '2026-12-01');
    set(inputs.endDate, '2027-02-28');
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submission = onSubmit.mock.calls[0]![0];
    expect(submission.mode).toBe('create');
    expect(submission.payload).toEqual(
      expect.objectContaining({
        name: 'Winter',
        cycleStartDate: new Date('2026-12-01').toISOString(),
        cycleEndDate: new Date('2027-02-28').toISOString(),
        seasonBagTarget: 30000,
        minimumBags: 18,
        recipientCount: 5,
      }),
    );
    expect(submission.payload).not.toHaveProperty('discountPercent');
    expect(submission.payload.prizes).toHaveLength(5);
  });
});
