/**
 * The extend-trial dialog speaks the admin's language and still sends what
 * the admin chose. Every string on it was English in all three locales.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { MISSING_VALUE } from '@/lib/format';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { ExtendTrialDialog } from '../extend-trial-dialog';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderDialog(locale: Locale, currentTrialEndsAt?: string) {
  const onConfirm = jest.fn();
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <ExtendTrialDialog
        open
        onOpenChange={jest.fn()}
        {...(currentTrialEndsAt !== undefined && { currentTrialEndsAt })}
        onConfirm={onConfirm}
      />
    </NextIntlClientProvider>,
  );
  return onConfirm;
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].dashboard.admin.establishments.extendTrial;

  it('is titled and labelled in the language', () => {
    renderDialog(locale, '2026-12-20T23:59:59.999Z');

    const dialog = screen.getByRole('dialog', { name: t.title });
    expect(dialog).toHaveTextContent(t.byDays);
    expect(dialog).toHaveTextContent(t.pickDate);
    expect(dialog).toHaveTextContent(t.notes);
    expect(screen.getByPlaceholderText(t.notesPlaceholder)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.cancel })).toBeInTheDocument();
  });

  it('a preset sends that many days', () => {
    const onConfirm = renderDialog(locale);

    fireEvent.click(screen.getByRole('button', { name: t.preset.replace('{days}', '14') }));
    fireEvent.click(screen.getByRole('button', { name: t.confirm }));

    expect(onConfirm).toHaveBeenCalledWith({ sendNotification: true, extendByDays: 14 });
  });
});

it('shows the current end date', () => {
  renderDialog('en', '2026-12-20T12:00:00.000Z');
  expect(screen.getByRole('dialog')).toHaveTextContent('Current trial ends: Dec 20, 2026');
});

it('with no current end date, the date reads as missing, not as the key', () => {
  renderDialog('en');
  expect(screen.getByRole('dialog')).toHaveTextContent(`Current trial ends: ${MISSING_VALUE}`);
});
