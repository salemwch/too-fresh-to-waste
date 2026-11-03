import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { LOCALE_COOKIE } from '@/lib/locale-cookie';
import { unsavedChanges } from '@/lib/unsaved-changes';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';
import { LanguageSwitcher, LanguageSwitcherCompact } from '../LanguageSwitcher';

/**
 * Both switchers open one picker: a disclosure of links, not a Radix menu (the
 * menu cost ~58 KB on every page with a header). The button says whether the
 * list is open; each language is a link to the same page in that language,
 * the current one marked `aria-current`. Esc closes it and puts focus back on
 * the button. The compact one used to cycle en -> fr -> ar with a full reload
 * per tap; it opens the same picker now.
 *
 * A language switch loads the page again in the new locale, so it goes through
 * the unsaved-changes guard (DESIGN.md §15.6). The preference cookie is written
 * only once the user chose to leave: "Keep editing" keeps the language too.
 */

const replace = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/admin/notifications',
}));

const MESSAGES = { en, fr, ar } as const;
const cookieLocale = () =>
  new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`).exec(document.cookie)?.[1];

beforeEach(() => {
  replace.mockClear();
  document.cookie = `${LOCALE_COOKIE}=; Max-Age=0; Path=/`;
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  unsavedChanges.cancel();
  unsavedChanges.release('form');
});

const renderIn = (ui: React.ReactNode, locale: keyof typeof MESSAGES = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );

const triggerName = (locale: keyof typeof MESSAGES, language: string) =>
  MESSAGES[locale].languageSwitcher.trigger.replace('{language}', language);

const trigger = () => screen.getByRole('button', { name: triggerName('en', 'English') });
const listOf = (button: HTMLElement) =>
  document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;

/** Opens the picker (Enter or Space on a button is a click) and returns the list. */
function open(): HTMLElement {
  const button = trigger();
  button.focus();
  fireEvent.click(button);
  return listOf(button);
}

function chooseFrench() {
  fireEvent.click(within(open()).getByRole('link', { name: 'Français' }));
}

describe.each([
  ['the header switcher', () => renderIn(<LanguageSwitcher />)],
  ['the compact switcher', () => renderIn(<LanguageSwitcherCompact />)],
])('%s', (_, mount) => {
  it('is a collapsed button that controls a hidden list, with a 44px hit area', () => {
    mount();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(listOf(trigger())).not.toBeVisible();
    expect(trigger().className).toMatch(/\b(min-h-11|size-11)\b/);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a list of links, each in its own language, the current one marked', () => {
    mount();
    const list = open();

    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(list).toBeVisible();
    const links = within(list).getAllByRole('link');
    expect(links.map(l => l.textContent)).toEqual(['English', 'Français', 'العربية']);
    expect(links.map(l => l.getAttribute('lang'))).toEqual(['en', 'fr', 'ar']);
    expect(links.map(l => l.getAttribute('hreflang'))).toEqual(['en', 'fr', 'ar']);
    expect(links.map(l => l.getAttribute('href'))).toEqual([
      '/en/admin/notifications',
      '/fr/admin/notifications',
      '/ar/admin/notifications',
    ]);
    expect(within(list).getByRole('link', { name: 'English' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(within(list).getByRole('link', { name: 'Français' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('Esc closes it and puts focus back on the button', () => {
    mount();
    const link = within(open()).getByRole('link', { name: 'Français' });
    link.focus();

    fireEvent.keyDown(link, { key: 'Escape' });

    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(trigger()).toHaveFocus();
    expect(replace).not.toHaveBeenCalled();
  });

  it('a click outside closes it', () => {
    mount();
    open();
    fireEvent.pointerDown(document.body);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('a press on a language does not hide the list before its click lands', () => {
    mount();
    const link = within(open()).getByRole('link', { name: 'Français' });

    fireEvent.pointerDown(link);
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(link);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('choosing the language already shown closes the list and does nothing else', () => {
    mount();
    fireEvent.click(within(open()).getByRole('link', { name: 'English' }));

    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(replace).not.toHaveBeenCalled();
    expect(cookieLocale()).toBeUndefined();
  });

  it('switches at once while nothing is unsaved', () => {
    mount();
    chooseFrench();
    expect(cookieLocale()).toBe('fr');
    expect(replace).toHaveBeenCalledWith('/admin/notifications', { locale: 'fr' });
  });

  it('keeps the query string and the hash, so a reset link keeps its token and a page its place', () => {
    window.history.replaceState(null, '', '/en/reset-password?token=abc#form');
    mount();
    chooseFrench();
    expect(replace).toHaveBeenCalledWith('/admin/notifications?token=abc#form', { locale: 'fr' });
  });

  it('leaves a modified click (new tab) to the browser', () => {
    mount();
    fireEvent.click(within(open()).getByRole('link', { name: 'Français' }), { ctrlKey: true });
    expect(replace).not.toHaveBeenCalled();
    expect(cookieLocale()).toBeUndefined();
  });

  it('with unsaved changes, asks first: "Keep editing" keeps the language and the cookie', () => {
    unsavedChanges.hold('form');
    mount();
    chooseFrench();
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
    chooseFrench();
    act(() => unsavedChanges.confirm());
    expect(cookieLocale()).toBe('fr');
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/admin/notifications', { locale: 'fr' });
  });
});

describe.each(['fr', 'ar'] as const)('the trigger name in %s', locale => {
  it('is translated, and names the current language', () => {
    const native = { fr: 'Français', ar: 'العربية' }[locale];
    renderIn(<LanguageSwitcherCompact />, locale);
    expect(screen.getByRole('button', { name: triggerName(locale, native) })).toBeTruthy();
  });
});
