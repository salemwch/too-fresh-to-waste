/**
 * The consent banner: shown to anyone without a recorded choice, reopened by
 * "Cookie settings", and the only thing that ever records a choice.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import {
  CONSENT_STORAGE_KEY,
  openConsentPreferences,
  readConsent,
  resetUnstoredConsentForTests,
} from '@/lib/analytics-consent';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import ar from '@/messages/ar.json';

import { CookieConsent } from '../CookieConsent';

import type { ComponentProps } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function renderBanner(locale: 'en' | 'fr' | 'ar' = 'en') {
  const messages = { en, fr, ar }[locale];
  return render(
    <NextIntlClientProvider locale={locale} messages={{ cookieConsent: messages.cookieConsent }}>
      <CookieConsent />
    </NextIntlClientProvider>,
  );
}

const banner = () => screen.queryByRole('dialog');
const afterFirstVisitDelay = () => act(() => jest.advanceTimersByTime(1500));
const afterExit = () => act(() => jest.advanceTimersByTime(300));

beforeEach(() => jest.useFakeTimers());

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
  resetUnstoredConsentForTests();
});

describe('a first visit', () => {
  it('asks, once the page has settled', () => {
    renderBanner();
    expect(banner()).toBeNull();

    afterFirstVisitDelay();

    expect(banner()).toHaveAccessibleName(en.cookieConsent.title);
  });

  it('ignoring the banner records nothing: no choice, analytics off', () => {
    renderBanner();
    afterFirstVisitDelay();
    act(() => jest.advanceTimersByTime(60_000));

    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBeNull();
    expect(readConsent()).toBe('unset');
  });

  it('offers no close button that could pass for a choice', () => {
    renderBanner();
    afterFirstVisitDelay();

    expect(
      screen.queryByRole('button', { name: en.cookieConsent.keepChoice }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['an invalid value', 'yes'],
    ['nothing readable', null],
  ])('asks again when the stored preference is %s', (_label, value) => {
    if (value === null) {
      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
    } else {
      localStorage.setItem(CONSENT_STORAGE_KEY, value);
    }
    renderBanner();
    afterFirstVisitDelay();

    expect(banner()).toBeInTheDocument();
  });
});

describe('a choice', () => {
  it.each([
    ['Accept', en.cookieConsent.accept, 'accepted'],
    ['Decline', en.cookieConsent.decline, 'declined'],
  ] as const)('%s is recorded the moment it is pressed', (_label, name, stored) => {
    renderBanner();
    afterFirstVisitDelay();

    fireEvent.click(screen.getByRole('button', { name }));

    // Before the exit animation: leaving now keeps the choice.
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe(stored);
    afterExit();
    expect(banner()).toBeNull();
  });

  it.each(['accepted', 'declined'])('a stored %s is not asked again', stored => {
    localStorage.setItem(CONSENT_STORAGE_KEY, stored);
    renderBanner();
    afterFirstVisitDelay();

    expect(banner()).toBeNull();
  });
});

describe('Cookie settings', () => {
  it('reopens the banner with the current choice, and takes focus', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    renderBanner();

    act(() => openConsentPreferences());

    expect(banner()).toBeInTheDocument();
    expect(screen.getByText(en.cookieConsent.statusAccepted)).toBeInTheDocument();
    expect(banner()).toHaveFocus();
  });

  it('withdrawing consent is one press of Decline', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    renderBanner();
    act(() => openConsentPreferences());

    fireEvent.click(screen.getByRole('button', { name: en.cookieConsent.decline }));

    expect(readConsent()).toBe('declined');
  });

  it('"Keep my choice" closes without changing anything', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'declined');
    renderBanner();
    act(() => openConsentPreferences());
    expect(screen.getByText(en.cookieConsent.statusDeclined)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: en.cookieConsent.keepChoice }));
    afterExit();

    expect(banner()).toBeNull();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('declined');
  });
});

describe.each(['fr', 'ar'] as const)('in %s', locale => {
  it('renders every label translated, no raw keys', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
    renderBanner(locale);
    act(() => openConsentPreferences());

    expect(banner()?.textContent).not.toMatch(/cookieConsent\./);
  });
});
