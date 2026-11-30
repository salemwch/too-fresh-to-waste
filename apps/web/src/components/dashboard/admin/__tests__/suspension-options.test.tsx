import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { useState } from 'react';
import { ESTABLISHMENT_SUSPENSION_KINDS } from '@foodwaste/shared';

import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import ar from '@/messages/ar.json';

import {
  DEFAULT_SUSPENSION_CHOICE,
  SuspensionOptions,
  canKeepOpenOrders,
  effectiveOpenOrders,
  type SuspensionChoice,
} from '../suspension-options';

/**
 * The suspend dialog's choices. A safety suspension always cancels the open
 * orders (the backend refuses `safety` + `keep` with 400
 * SAFETY_SUSPENSION_CANCELS_ORDERS), so the form must never send that pair.
 */

const MESSAGES = { en, fr, ar } as const;
const copy = en.dashboard.admin.establishments.confirmSuspend;

let intlErrors: IntlError[] = [];
let lastChoice: SuspensionChoice | null = null;

beforeEach(() => {
  intlErrors = [];
  lastChoice = null;
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function Harness({ initial }: { initial: SuspensionChoice }) {
  const [value, setValue] = useState(initial);
  return (
    <SuspensionOptions
      value={value}
      onChange={next => {
        lastChoice = next;
        setValue(next);
      }}
    />
  );
}

function renderIn(initial: SuspensionChoice, locale: keyof typeof MESSAGES = 'en') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <Harness initial={initial} />
    </NextIntlClientProvider>,
  );
}

const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(name) });

describe('effectiveOpenOrders', () => {
  it.each(ESTABLISHMENT_SUSPENSION_KINDS)('%s + cancel sends cancel', kind => {
    expect(effectiveOpenOrders({ kind, openOrders: 'cancel' })).toBe('cancel');
  });

  it('keeps the orders only for a kind that allows it', () => {
    expect(effectiveOpenOrders({ kind: 'administrative', openOrders: 'keep' })).toBe('keep');
    expect(effectiveOpenOrders({ kind: 'subscription', openOrders: 'keep' })).toBe('keep');
    // A stale "keep" left from before the switch to safety is never sent.
    expect(effectiveOpenOrders({ kind: 'safety', openOrders: 'keep' })).toBe('cancel');
  });

  it('allows keeping for every kind except safety', () => {
    expect(ESTABLISHMENT_SUSPENSION_KINDS.filter(canKeepOpenOrders)).toEqual([
      'administrative',
      'subscription',
    ]);
  });

  it('defaults to what the backend applies when the fields are left out', () => {
    expect(DEFAULT_SUSPENSION_CHOICE).toEqual({ kind: 'administrative', openOrders: 'cancel' });
  });
});

describe('SuspensionOptions', () => {
  it('shows one option per kind and per choice, with the defaults checked', () => {
    renderIn(DEFAULT_SUSPENSION_CHOICE);

    expect(screen.getAllByRole('radio')).toHaveLength(5);
    expect(radio(copy.kindTitle.administrative)).toBeChecked();
    expect(radio(copy.openOrdersTitle.cancel)).toBeChecked();
    expect(radio(copy.openOrdersTitle.keep)).toBeEnabled();
    expect(screen.queryByText(copy.safetyCancels)).toBeNull();
  });

  it('lets a non-safety suspension keep the open orders', () => {
    renderIn(DEFAULT_SUSPENSION_CHOICE);

    fireEvent.click(radio(copy.openOrdersTitle.keep));

    expect(lastChoice).toEqual({ kind: 'administrative', openOrders: 'keep' });
    expect(radio(copy.openOrdersTitle.keep)).toBeChecked();
  });

  it('disables "keep" for safety, shows why, and shows cancel as the choice', () => {
    renderIn({ kind: 'administrative', openOrders: 'keep' });

    fireEvent.click(radio(copy.kindTitle.safety));

    const keep = radio(copy.openOrdersTitle.keep);
    expect(keep).toBeDisabled();
    expect(keep).not.toBeChecked();
    expect(radio(copy.openOrdersTitle.cancel)).toBeChecked();
    const note = screen.getByText(copy.safetyCancels);
    expect(keep).toHaveAttribute('aria-describedby', note.id);
  });

  it('offers "keep" again when the admin moves off safety', () => {
    renderIn({ kind: 'safety', openOrders: 'cancel' });
    expect(radio(copy.openOrdersTitle.keep)).toBeDisabled();

    fireEvent.click(radio(copy.kindTitle.subscription));

    expect(radio(copy.openOrdersTitle.keep)).toBeEnabled();
    expect(screen.queryByText(copy.safetyCancels)).toBeNull();
  });

  it.each(['fr', 'ar'] as const)('renders every label in %s', locale => {
    renderIn({ kind: 'safety', openOrders: 'cancel' }, locale);
    const local = MESSAGES[locale].dashboard.admin.establishments.confirmSuspend;
    for (const kind of ESTABLISHMENT_SUSPENSION_KINDS) {
      expect(screen.getByText(local.kindTitle[kind])).toBeInTheDocument();
    }
    expect(screen.getByText(local.safetyCancels)).toBeInTheDocument();
  });
});
