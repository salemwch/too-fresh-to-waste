import { fireEvent, render, screen } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { DashboardWelcomeHeader } from '../dashboard-welcome-header';

/**
 * The welcome header's avatar and rank pill. The photo was a bare `<img>`:
 * the full-size upload on every dashboard load, and a broken image for a host
 * the app does not serve. It now goes through `next/image` when the optimiser
 * may fetch the URL (the hosts in `image-remote-patterns.js`), and shows the
 * initials for any other URL. The pill was padded with physical `pl-`/`pr-`,
 * so its photo hugged the wrong edge in Arabic.
 */

let mockGoal: unknown;
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMerchantRank: () => ({ data: { rank: 3 } }),
  useMonthlyGoal: () => ({ data: mockGoal }),
}));
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/merchant/dashboard',
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));
// The bell has its own suite (notifications-bell.test.tsx); here only where it sits.
jest.mock('@/components/dashboard/notifications-bell', () => ({
  NotificationsBell: () => <div data-testid='notifications-bell' />,
}));

const SUPABASE_PHOTO = 'https://abc.supabase.co/storage/v1/object/public/uploads/avatars/salma.jpg';

function renderWithPhoto(profileImage: string | null) {
  useAuthStore.setState({
    user: { firstName: 'Salma', lastName: 'Ben Ali', profileImage },
  } as never);
  return render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <DashboardWelcomeHeader establishment={null} />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  useAuthStore.setState({ user: null } as never);
  mockGoal = undefined;
});

describe('the welcome header avatar', () => {
  it('a photo on an allowed host goes through the image optimiser', () => {
    renderWithPhoto(SUPABASE_PHOTO);

    const photo = screen.getByRole('img', { name: 'Salma' });
    expect(photo.getAttribute('src')).toContain('/_next/image?url=');
    expect(photo.getAttribute('src')).toContain(encodeURIComponent(SUPABASE_PHOTO));
  });

  it('a photo on a host the optimiser may not fetch shows the initials', () => {
    renderWithPhoto('https://platform-lookaside.fbsbx.com/platform/profilepic/?asid=1');

    expect(screen.queryByRole('img', { name: 'Salma' })).toBeNull();
    expect(screen.getByText('SB')).toBeInTheDocument();
  });

  it('no photo shows the initials', () => {
    renderWithPhoto(null);

    expect(screen.queryByRole('img', { name: 'Salma' })).toBeNull();
    expect(screen.getByText('SB')).toBeInTheDocument();
  });

  it('the rank pill is padded by logical sides, so it mirrors in Arabic', () => {
    renderWithPhoto(null);

    const pill = screen.getByText('#3').closest('.rounded-full.glass');
    expect(pill).not.toBeNull();
    expect(pill?.className).toMatch(/\bps-3\b/u);
    expect(pill?.className).toMatch(/\bpe-md\b/u);
    // Spacing from DESIGN.md tokens or numeric steps, no arbitrary pixels.
    expect(pill?.className).not.toMatch(/(^|\s)(pl|pr)-|-\[\d+px\]/u);
  });
});

const MESSAGES = { en, fr, ar } as const;

describe.each(['en', 'fr', 'ar'] as const)('the welcome header in %s', locale => {
  it('words the rank and the monthly goal in the language', () => {
    mockGoal = { currentMonthBags: 12, targetBagsPerMonth: 300, progressPercentage: 4 };
    useAuthStore.setState({ user: { firstName: 'Salma', lastName: 'Ben Ali' } } as never);
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <DashboardWelcomeHeader establishment={null} />
      </NextIntlClientProvider>,
    );
    const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'dashboard' });

    expect(screen.getByText(t('rankLabel'))).toBeInTheDocument();
    expect(screen.getByText(t('monthlyGoalTitle'))).toBeInTheDocument();
    expect(
      screen.getByText(t('monthlyGoalBags', { current: 12, target: 300 })),
    ).toBeInTheDocument();
    if (locale !== 'en') {
      expect(screen.queryByText('Rank')).toBeNull();
      expect(screen.queryByText(/Monthly Green Goal/u)).toBeNull();
    }
    if (locale !== 'fr') expect(screen.queryByText(/paniers sauvés/u)).toBeNull();
  });
});

describe.each(['en', 'fr', 'ar'] as const)('the welcome greeting in %s', locale => {
  it('greets a merchant with no first name in the language', () => {
    useAuthStore.setState({ user: { firstName: null, lastName: null } } as never);
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <DashboardWelcomeHeader establishment={null} />
      </NextIntlClientProvider>,
    );
    const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'dashboard' });

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent(t('greeting', { name: t('greetingFallbackName') }));
    if (locale !== 'en') expect(heading).not.toHaveTextContent('Merchant');
  });
});

describe('the welcome header sizes', () => {
  it('uses DESIGN.md type sizes and tokens, not invented values', () => {
    mockGoal = { currentMonthBags: 12, targetBagsPerMonth: 300, progressPercentage: 4 };
    const { container } = renderWithPhoto(null);

    const initials = screen.getByText('SB');
    expect(initials).toHaveClass('size-9', 'bg-primary/10', 'text-xs');
    expect(initials).not.toHaveAttribute('style');
    expect(screen.getByText('#3').parentElement).toHaveClass('text-sm');
    expect(screen.getByRole('heading', { level: 1 }).className).not.toMatch(/leading-\[/u);

    // Every value is a DESIGN.md token or an allowed step, the open language
    // menu's included (owner, 2026-12-04: the closest existing one, no new values).
    fireEvent.click(screen.getByRole('button', { name: en.dashboard.headerSwitchLanguage }));
    expect(screen.getByRole('button', { name: 'FR' })).toBeInTheDocument();
    // A dropdown sits at z-20 (DESIGN.md §7.6); modals keep z-50 above it.
    expect(screen.getByRole('button', { name: 'FR' }).parentElement).toHaveClass('z-20');
    expect(screen.getByRole('button', { name: 'FR' }).parentElement).not.toHaveClass('z-50');
    const classes = [...container.querySelectorAll('*')].map(n => n.getAttribute('class') ?? '');
    const arbitrary = classes.flatMap(name => name.match(/\S+?[-/]\[[^\]]+\]/gu) ?? []);
    expect(arbitrary).toEqual([]);
  });
});

/** How each language named the search button the header no longer has. */
const SEARCH = { en: 'Search', fr: 'Rechercher', ar: 'بحث' } as const;

describe.each(['en', 'fr', 'ar'] as const)('the welcome header buttons in %s', locale => {
  it('name the language button in the language, and hold the bell but no search', () => {
    useAuthStore.setState({ user: { firstName: 'Salma', lastName: 'Ben Ali' } } as never);
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <DashboardWelcomeHeader establishment={null} />
      </NextIntlClientProvider>,
    );
    const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'dashboard' });

    expect(screen.getByRole('button', { name: t('headerSwitchLanguage') })).toBeInTheDocument();
    if (locale !== 'en')
      expect(screen.queryByRole('button', { name: 'Switch language' })).toBeNull();
    // The Offers and Orders pages have their own search boxes; this one did nothing.
    for (const name of Object.values(SEARCH)) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByTestId('notifications-bell')).toBeInTheDocument();
  });
});

describe('the bell in the welcome header', () => {
  // Below xl the shell's mobile header (`xl:hidden`) carries the bell: one
  // bell per width, never two side by side.
  it('shows from the xl width only, where the mobile header is gone', () => {
    renderWithPhoto(null);

    const wrapper = screen.getByTestId('notifications-bell').parentElement as HTMLElement;
    expect(wrapper).toHaveClass('hidden', 'xl:block');
  });
});
