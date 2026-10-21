/**
 * Where each download button takes a visitor (2026-10-21), rendered from the
 * real locale files.
 *
 * Google Play is published, so its buttons are links; the App Store is not,
 * so its buttons open the "coming soon on the App Store" popup, which carries
 * the Google Play link. A generic "Download the app" CTA links to Google Play,
 * except on an iPhone, where it opens that popup instead.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import Footer from '@/components/layout/Footer';
import { useAppLaunchModal } from '@/lib/app-launch-modal.store';
import { AppDownloadButton } from '../AppDownloadButton';
import { AppLaunchModal } from '../AppLaunchModal';
import InfiniteMarquee from '../InfiniteMarquee';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  usePathname: () => '/',
}));

const PLAY = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/129.0 Mobile';

const MESSAGES = { en, fr, ar } as const;

const renderIn = (locale: keyof typeof MESSAGES, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );

const realUa = navigator.userAgent;
const browseAs = (userAgent: string) =>
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });

afterEach(() => {
  browseAs(realUa);
  act(() => useAppLaunchModal.getState().close());
});

describe.each(['en', 'fr', 'ar'] as const)('download buttons (%s)', locale => {
  const m = MESSAGES[locale];

  it('the App Store popup links to Google Play, in a new tab', () => {
    renderIn(locale, <AppLaunchModal />);
    act(() => useAppLaunchModal.getState().open());

    const dialog = screen.getByRole('dialog');
    const play = within(dialog).getByRole('link', { name: m.appLaunchModal.playCta });
    expect(play).toHaveAttribute('href', PLAY);
    expect(play).toHaveAttribute('target', '_blank');
    expect(play).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('the footer links Google Play and opens the popup for the App Store', () => {
    renderIn(
      locale,
      <>
        <Footer />
        <AppLaunchModal />
      </>,
    );

    const footer = screen.getByRole('contentinfo');
    expect(
      within(footer)
        .getAllByRole('link')
        .map(a => a.getAttribute('href')),
    ).toContain(PLAY);
    // The App Store entry is the one button in the footer that is not a link.
    const appStore = within(footer)
      .getAllByRole('button')
      .find(b => b.querySelector('svg path')?.getAttribute('d')?.startsWith('M18.71'));
    expect(appStore).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(appStore as HTMLElement);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('the marquee says how people pay today, from the messages', () => {
    renderIn(locale, <InfiniteMarquee />);
    expect(screen.getAllByText(m.marquee.payOnReceipt).length).toBeGreaterThan(0);
  });
});

describe('a generic "Download the app" CTA', () => {
  const renderCta = (platform?: 'android' | 'ios') =>
    renderIn(
      'en',
      <>
        <AppDownloadButton {...(platform ? { platform } : {})}>Download</AppDownloadButton>
        <AppLaunchModal />
      </>,
    );

  it('links to Google Play', () => {
    renderCta();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', PLAY);
  });

  it('on an Android phone, follows the link', () => {
    browseAs(ANDROID);
    renderCta();
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.click(screen.getByRole('link', { name: 'Download' }))).toBe(true);
    expect(useAppLaunchModal.getState().isOpen).toBe(false);
  });

  it('on an iPhone, opens the App Store popup instead of Google Play', () => {
    browseAs(IPHONE);
    renderCta();
    expect(fireEvent.click(screen.getByRole('link', { name: 'Download' }))).toBe(false);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('runs the caller side effect on an iPhone too (closing a menu)', () => {
    browseAs(IPHONE);
    const onActivate = jest.fn();
    renderIn('en', <AppDownloadButton onActivate={onActivate}>Download</AppDownloadButton>);
    fireEvent.click(screen.getByRole('link', { name: 'Download' }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('an explicit Google Play button stays a link on an iPhone', () => {
    // The visitor chose Google Play by name; only the generic CTA reroutes.
    browseAs(IPHONE);
    renderCta('android');
    expect(fireEvent.click(screen.getByRole('link', { name: 'Download' }))).toBe(true);
    expect(useAppLaunchModal.getState().isOpen).toBe(false);
  });
});
