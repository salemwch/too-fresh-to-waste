import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { Breadcrumbs } from '../breadcrumbs';

/**
 * The admin breadcrumbs asked `t` for every URL segment and relied on it
 * throwing for an unknown one. It does not throw: it reports a missing
 * message and returns its path, so `/admin/drivers/map` read "Drivers ›
 * dashboard.nav.map", and an id segment reached the screen. Each crumb is now
 * named from the sidebar's own entry (or a sub-page's key), and a segment with
 * no name is left out.
 */

let mockPathname = '/fr/admin';
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderAt(locale: Locale, path: string) {
  mockPathname = `/${locale}${path}`;
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      <Breadcrumbs />
    </NextIntlClientProvider>,
  );
  const d = MESSAGES[locale].dashboard;
  return { nav: d.nav, crumbs: d.breadcrumbs, trail: () => screen.getByRole('navigation') };
}

describe.each(['fr', 'ar'] as const)('in %s', locale => {
  it('names each level as the sidebar does, and marks the page open', () => {
    const { nav, crumbs, trail } = renderAt(locale, '/admin/drivers/map');

    expect(trail()).toHaveAccessibleName(crumbs.label);
    expect(within(trail()).getByRole('link', { name: nav.admin })).toHaveAttribute(
      'href',
      `/${locale}/admin`,
    );
    expect(within(trail()).getByRole('link', { name: nav.drivers })).toHaveAttribute(
      'href',
      `/${locale}/admin/drivers`,
    );
    expect(within(trail()).getByText(nav.driverMap)).toHaveAttribute('aria-current', 'page');
  });

  it('a page with no sidebar entry has its own name', () => {
    const { crumbs, trail } = renderAt(locale, '/admin/voting/winners');

    expect(within(trail()).getByText(crumbs.winners)).toHaveAttribute('aria-current', 'page');
  });

  it('leaves out a segment it cannot name, rather than show it raw', () => {
    const { nav, trail } = renderAt(locale, '/admin/users/507f1f77bcf86cd799439011');

    expect(trail()).not.toHaveTextContent('507f1f77bcf86cd799439011');
    expect(within(trail()).getByRole('link', { name: nav.users })).toBeInTheDocument();
    expect(within(trail()).queryAllByRole('link')).toHaveLength(2);
  });
});

it('shows no trail on a top-level page', () => {
  renderAt('en', '/admin');
  expect(screen.queryByRole('navigation')).toBeNull();
});
