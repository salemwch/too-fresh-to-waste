/**
 * The site header for keyboard and screen-reader users (DESIGN.md §11, §13.7):
 * the skip link, the desktop disclosure menus, `aria-current`, and the mobile
 * menu's focus handling. Rendered from the real locale files and found by the
 * names a visitor hears.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';

import Header from '../Header';

import type { ComponentProps } from 'react';

let mockPathname = '/';
jest.mock('@/i18n/routing', () => ({
  Link: ({
    href,
    children,
    replace: _replace,
    ...props
  }: ComponentProps<'a'> & { href: string; replace?: boolean }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  usePathname: () => mockPathname,
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
let mockNextPathname = '/en';
jest.mock('next/navigation', () => ({ usePathname: () => mockNextPathname }));

const scrollTo = jest.fn();

/** jsdom has no PointerEvent, so `pointerType` would never reach React. */
class TestPointerEvent extends MouseEvent {
  readonly pointerType: string;
  constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? '';
  }
}

/** A controllable `(min-width: 1024px)`: jsdom has no matchMedia. */
let desktopMatches = false;
const mediaListeners = new Set<() => void>();
function resizeTo(desktop: boolean) {
  desktopMatches = desktop;
  act(() => mediaListeners.forEach(listener => listener()));
}

beforeAll(() => {
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo });
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: TestPointerEvent });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => ({
      media,
      get matches() {
        return desktopMatches;
      },
      addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
    }),
  });
});
beforeEach(() => {
  mockPathname = '/';
  mockNextPathname = '/en';
  desktopMatches = false;
  scrollTo.mockClear();
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
});

const h = en.header;

function renderHeader(messages: typeof en = en, locale = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <Header />
      <main>
        <button type='button'>First control of the page</button>
      </main>
    </NextIntlClientProvider>,
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

describe('the skip link', () => {
  it('is the first focusable element and moves focus past the header', () => {
    const { container } = renderHeader();
    const first = container.querySelector<HTMLElement>(FOCUSABLE);
    expect(first).toHaveTextContent(h.a11y.skipToContent);

    fireEvent.click(first as HTMLElement);

    const target = document.activeElement as HTMLElement;
    expect(target.id).toBe(first?.getAttribute('href')?.slice(1));
    expect(target).toHaveAttribute('tabindex', '-1');
    // It lands after the header and before the page's own content.
    const header = screen.getByRole('banner');
    expect(header.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const pageLink = screen.getByRole('button', { name: 'First control of the page' });
    expect(
      target.compareDocumentPosition(pageLink) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('is translated', () => {
    renderHeader(ar as unknown as typeof en, 'ar');
    expect(screen.getByRole('link', { name: ar.header.a11y.skipToContent })).toBeTruthy();
  });
});

describe('the desktop menus (disclosure navigation)', () => {
  const aboutButton = () =>
    screen.getByRole('button', { name: h.a11y.submenu.replace('{label}', h.nav.whyChooseUs) });
  const panelOf = (button: HTMLElement) =>
    document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;

  it('keeps the label a link and gives the chevron its own collapsed button', () => {
    renderHeader();
    const nav = screen.getByRole('navigation', { name: h.a11y.mainNav });
    expect(within(nav).getByRole('link', { name: h.nav.whyChooseUs })).toHaveAttribute(
      'href',
      '#features',
    );
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    expect(panelOf(aboutButton())).not.toBeVisible();
  });

  it('opens on click (Enter / Space on a button) and closes on a second one', () => {
    renderHeader();
    fireEvent.click(aboutButton());
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');
    expect(panelOf(aboutButton())).toBeVisible();
    expect(
      within(panelOf(aboutButton())).getByRole('link', {
        name: h.dropdown.about.sections.aboutUs.links.heroes,
      }),
    ).toHaveAttribute('href', '/heroes');

    fireEvent.click(aboutButton());
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    expect(panelOf(aboutButton())).not.toBeVisible();
  });

  it('Esc inside the open menu closes it and returns focus to its button', () => {
    renderHeader();
    fireEvent.click(aboutButton());
    const link = within(panelOf(aboutButton())).getByRole('link', {
      name: h.dropdown.about.sections.aboutUs.links.careers,
    });
    link.focus();

    fireEvent.keyDown(link, { key: 'Escape' });

    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    expect(aboutButton()).toHaveFocus();
  });

  it('closes when focus leaves the item, and stays open while it moves inside', () => {
    renderHeader();
    fireEvent.click(aboutButton());
    const panel = panelOf(aboutButton());
    const inside = within(panel).getByRole('link', {
      name: h.dropdown.about.sections.aboutUs.links.esg,
    });

    fireEvent.blur(aboutButton(), { relatedTarget: inside });
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.blur(inside, {
      relatedTarget: screen.getByRole('button', { name: 'First control of the page' }),
    });
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
  });

  const item = () => aboutButton().parentElement as HTMLElement;

  it('still opens on hover with a mouse', () => {
    renderHeader();
    fireEvent.pointerEnter(item(), { pointerType: 'mouse' });
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');
  });

  it('a tap on a touch screen opens it and keeps it open (no hover then click flash)', () => {
    renderHeader();
    // What an iPad sends for one tap on the chevron: the touch pointer, the
    // emulated mouse hover, then the click.
    fireEvent.pointerEnter(item(), { pointerType: 'touch' });
    fireEvent.mouseEnter(item());
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(aboutButton());
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');
  });

  describe('when the mouse leaves', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('closes the panel after a short delay', () => {
      renderHeader();
      fireEvent.pointerEnter(item(), { pointerType: 'mouse' });
      fireEvent.pointerLeave(item(), { pointerType: 'mouse' });
      expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');
      act(() => jest.advanceTimersByTime(200));
      expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    });

    it('keeps a panel that holds keyboard focus; focus leaving closes it', () => {
      renderHeader();
      fireEvent.click(aboutButton());
      const link = within(panelOf(aboutButton())).getByRole('link', {
        name: h.dropdown.about.sections.aboutUs.links.careers,
      });
      link.focus();

      fireEvent.pointerEnter(item(), { pointerType: 'mouse' });
      fireEvent.pointerLeave(item(), { pointerType: 'mouse' });
      act(() => jest.advanceTimersByTime(200));
      expect(aboutButton()).toHaveAttribute('aria-expanded', 'true');
      expect(panelOf(aboutButton())).toBeVisible();

      fireEvent.blur(link, {
        relatedTarget: screen.getByRole('button', { name: 'First control of the page' }),
      });
      expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    });
  });

  it('a click outside closes it', () => {
    renderHeader();
    fireEvent.click(aboutButton());
    fireEvent.pointerDown(screen.getByRole('button', { name: 'First control of the page' }));
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('Esc with focus elsewhere closes a hovered panel without taking focus', () => {
    renderHeader();
    const outside = screen.getByRole('button', { name: 'First control of the page' });
    outside.focus();
    fireEvent.pointerEnter(item(), { pointerType: 'mouse' });
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(aboutButton()).toHaveAttribute('aria-expanded', 'false');
    expect(outside).toHaveFocus();
  });

  it('a link whose text is its label carries no aria-label', () => {
    renderHeader();
    const nav = screen.getByRole('navigation', { name: h.a11y.mainNav });
    expect(within(nav).getByRole('link', { name: h.nav.theApp })).not.toHaveAttribute('aria-label');
  });
});

describe('aria-current', () => {
  it('marks the link to the page being shown, on desktop and in the mobile menu', () => {
    mockPathname = '/consumer';
    renderHeader();
    const desktop = screen.getByRole('navigation', { name: h.a11y.mainNav });
    expect(within(desktop).getByRole('link', { name: h.nav.theApp })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(desktop).getByRole('link', { name: h.nav.ourPath })).not.toHaveAttribute(
      'aria-current',
    );

    fireEvent.click(screen.getByRole('button', { name: h.a11y.openMenu }));
    const mobile = screen.getByRole('navigation', { name: h.a11y.mobileNav });
    expect(within(mobile).getByRole('link', { name: h.nav.theApp })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('the mobile menu', () => {
  const hamburger = () =>
    screen.getByRole('button', { name: new RegExp(`^(${h.a11y.openMenu}|${h.a11y.closeMenu})$`) });
  const panel = () => document.getElementById('mobile-menu') as HTMLElement;
  const focusables = () => Array.from(panel().querySelectorAll<HTMLElement>(FOCUSABLE));

  it('is a plain navigation list, not an ARIA menu', () => {
    renderHeader();
    fireEvent.click(hamburger());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    const nav = screen.getByRole('navigation', { name: h.a11y.mobileNav });
    expect(within(nav).getAllByRole('list').length).toBeGreaterThan(0);
    const accordion = within(nav).getByRole('button', { name: h.nav.whyChooseUs });
    expect(accordion).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(accordion.getAttribute('aria-controls') ?? '')).not.toBeNull();
  });

  it('moves focus into the menu when it opens', () => {
    renderHeader();
    fireEvent.click(hamburger());
    expect(hamburger()).toHaveAttribute('aria-expanded', 'true');
    expect(hamburger()).toHaveAccessibleName(h.a11y.closeMenu);
    expect(focusables()[0]).toHaveFocus();
  });

  it('Esc closes it and returns focus to the hamburger', () => {
    renderHeader();
    fireEvent.click(hamburger());

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });

    expect(panel()).toBeNull();
    expect(hamburger()).toHaveAttribute('aria-expanded', 'false');
    expect(hamburger()).toHaveFocus();
  });

  it('returns focus to the hamburger when closed from the backdrop too', () => {
    renderHeader();
    fireEvent.click(hamburger());
    fireEvent.click(panel().previousElementSibling as HTMLElement);
    expect(panel()).toBeNull();
    expect(hamburger()).toHaveFocus();
  });

  it('traps Tab: from the last item to the hamburger, and Shift+Tab back round', () => {
    renderHeader();
    fireEvent.click(hamburger());
    const items = focusables();
    const last = items[items.length - 1] as HTMLElement;

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(hamburger()).toHaveFocus();

    fireEvent.keyDown(hamburger(), { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });

  it('pulls focus back in when it has escaped the menu', () => {
    renderHeader();
    fireEvent.click(hamburger());
    const outside = screen.getByRole('button', { name: 'First control of the page' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Tab' });
    expect(hamburger()).toHaveFocus();
  });

  it('gives the hamburger a 44px hit area', () => {
    renderHeader();
    expect(hamburger()).toHaveClass('size-11');
  });

  it('closes when the window grows to the desktop layout, releasing the scroll lock and the Tab trap', () => {
    renderHeader();
    fireEvent.click(hamburger());
    expect(document.body.style.overflow).toBe('hidden');

    resizeTo(true);

    expect(panel()).toBeNull();
    expect(hamburger()).toHaveAttribute('aria-expanded', 'false');
    expect(document.body.style.overflow).not.toBe('hidden');
    const outside = screen.getByRole('button', { name: 'First control of the page' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Tab' });
    expect(outside).toHaveFocus();
  });

  it('stays open when the window grows but stays below the desktop layout', () => {
    renderHeader();
    fireEvent.click(hamburger());
    resizeTo(false);
    expect(panel()).not.toBeNull();
  });

  it('Esc closes the language list first, and only the next Esc closes the menu', () => {
    renderHeader();
    fireEvent.click(hamburger());
    // The compact switcher, the one in the phone header (first in the DOM).
    const [languages] = screen.getAllByRole('button', {
      name: en.languageSwitcher.trigger.replace('{language}', 'English'),
    }) as [HTMLElement];
    fireEvent.click(languages);
    expect(languages).toHaveAttribute('aria-expanded', 'true');
    languages.focus();

    fireEvent.keyDown(languages, { key: 'Escape' });
    expect(languages).toHaveAttribute('aria-expanded', 'false');
    expect(languages).toHaveFocus();
    expect(panel()).not.toBeNull();

    fireEvent.keyDown(languages, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(hamburger()).toHaveFocus();
  });
});

describe('navigation history', () => {
  it('does not scroll to the top on mount or when the path changes, so Back keeps the place', () => {
    const { rerender } = renderHeader();
    mockPathname = '/consumer';
    act(() => {
      rerender(
        <NextIntlClientProvider locale='en' messages={en}>
          <Header />
        </NextIntlClientProvider>,
      );
    });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('after Back lands at a scrolled position, the header shows its scrolled colour', () => {
    const { rerender } = renderHeader();
    expect(screen.getByRole('banner')).toHaveClass('bg-primary-500');

    // Back to a page the reader had scrolled down: the position is restored
    // with no scroll event (the same scrollY as the page before).
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 });
    mockPathname = '/consumer';
    mockNextPathname = '/en/consumer';
    act(() => {
      rerender(
        <NextIntlClientProvider locale='en' messages={en}>
          <Header />
        </NextIntlClientProvider>,
      );
    });

    expect(screen.getByRole('banner')).toHaveClass('bg-brand-cream');
  });
});
