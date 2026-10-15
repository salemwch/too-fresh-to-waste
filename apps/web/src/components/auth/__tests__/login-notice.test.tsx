/**
 * The sentence the login page shows when someone was sent there: a session
 * that ended (AuthGuard), a disabled account (AuthGuard), or a verified email
 * whose session could not be read (the email-verified page).
 *
 * Before this, AuthGuard put `reason=suspended` in the URL and nothing read it,
 * so a disabled account got the plain login form with no explanation.
 */
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import { LoginNotice, readLoginNotice } from '../login-notice';

const MESSAGES = { en, fr, ar } as const;
const REASONS = ['expired', 'suspended', 'signed-out', 'verified'] as const;

describe('readLoginNotice', () => {
  it.each(REASONS)('accepts our reason "%s"', reason => {
    expect(readLoginNotice(reason)).toBe(reason);
  });

  it.each([null, '', 'EXPIRED', 'expired ', 'hacked', '<script>'])(
    'shows nothing for %p: a URL can pick one of our sentences, never write one',
    value => {
      expect(readLoginNotice(value)).toBeNull();
    },
  );
});

describe.each(['en', 'fr', 'ar'] as const)('LoginNotice (%s)', locale => {
  it.each(REASONS)('says why for "%s", politely announced', reason => {
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <LoginNotice reason={reason} />
      </NextIntlClientProvider>,
    );

    const notice = screen.getByRole('status');
    const key = reason === 'signed-out' ? 'signedOut' : reason;
    expect(notice).toHaveTextContent(MESSAGES[locale].auth.loginNotice[key]);
  });
});
