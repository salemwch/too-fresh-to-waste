import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { ConfirmActionDialog } from '@/components/dashboard/admin/confirm-action-dialog';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { Dialog, DialogContent, DialogTitle } from '../dialog';

/**
 * Every dialog's close button was named "Close" for a screen reader, in every
 * language: the shared component's default. The web's DialogContent names it
 * from `dialog.close` in the page language.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      {ui}
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].dialog.close;
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  it('the close button is named in the page language', () => {
    const close = renderIn(
      locale,
      <Dialog open>
        <DialogContent>
          <DialogTitle>title</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole('button', { name: close })).toBeInTheDocument();
    if (locale !== 'en') expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('a dialog built on it (the admin confirmation) has the same name', () => {
    const close = renderIn(
      locale,
      <ConfirmActionDialog
        open
        onOpenChange={() => undefined}
        title='title'
        description='description'
        onConfirm={() => undefined}
      />,
    );

    expect(screen.getByRole('button', { name: close })).toBeInTheDocument();
  });
});

it("a caller's own label is kept", () => {
  renderIn(
    'fr',
    <Dialog open>
      <DialogContent closeLabel='Fermer la fenêtre'>
        <DialogTitle>title</DialogTitle>
      </DialogContent>
    </Dialog>,
  );

  expect(screen.getByRole('button', { name: 'Fermer la fenêtre' })).toBeInTheDocument();
});
