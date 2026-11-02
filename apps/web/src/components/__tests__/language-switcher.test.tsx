import { act, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { unsavedChanges } from '@/lib/unsaved-changes';

import { LanguageSwitcher, LanguageSwitcherCompact } from '../LanguageSwitcher';

/**
 * A language switch loads the page again in the new locale, so it goes through
 * the unsaved-changes guard (DESIGN.md §15.6). The preference cookie is written
 * only once the user chose to leave: "Keep editing" keeps the language too.
 */

const replace = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/admin/notifications',
}));

const cookieLocale = () => /(?:^|; )NEXT_LOCALE=([^;]*)/.exec(document.cookie)?.[1];

beforeEach(() => {
  replace.mockClear();
  document.cookie = 'NEXT_LOCALE=; Max-Age=0; Path=/';
});
afterEach(() => {
  unsavedChanges.cancel();
  unsavedChanges.release('form');
});

const renderIn = (ui: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale='en' messages={{}}>
      {ui}
    </NextIntlClientProvider>,
  );

describe.each([
  [
    'the inline switcher',
    () => renderIn(<LanguageSwitcher variant='inline' />),
    () => fireEvent.click(screen.getByRole('button', { name: 'Switch to French' })),
    'fr',
  ],
  [
    'the compact switcher',
    () => renderIn(<LanguageSwitcherCompact />),
    () => fireEvent.click(screen.getByRole('button', { name: /Current language: English/ })),
    'fr',
  ],
])('%s', (_, mount, choose, next) => {
  it('switches at once while nothing is unsaved', () => {
    mount();
    choose();
    expect(cookieLocale()).toBe(next);
    expect(replace).toHaveBeenCalledWith('/admin/notifications', { locale: next });
  });

  it('with unsaved changes, asks first: "Keep editing" keeps the language and the cookie', () => {
    unsavedChanges.hold('form');
    mount();
    choose();
    expect(unsavedChanges.getSnapshot().pending).toBe(true);
    expect(cookieLocale()).toBeUndefined();
    expect(replace).not.toHaveBeenCalled();

    act(() => unsavedChanges.cancel());
    expect(cookieLocale()).toBeUndefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it('with unsaved changes, "Discard and leave" writes the cookie and switches', () => {
    unsavedChanges.hold('form');
    mount();
    choose();
    act(() => unsavedChanges.confirm());
    expect(cookieLocale()).toBe(next);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/admin/notifications', { locale: next });
  });
});
