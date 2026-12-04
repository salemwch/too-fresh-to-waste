import { render, screen } from '@testing-library/react';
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

    // The values DESIGN.md has a token or a numeric step for carry no arbitrary;
    // these three have none (listed for a decision, not invented).
    const classes = [...container.querySelectorAll('*')].map(n => n.getAttribute('class') ?? '');
    const arbitrary = classes.flatMap(name => name.match(/\S+?[-/]\[[^\]]+\]/gu) ?? []);
    expect(arbitrary.sort()).toEqual(['bg-primary-500/[0.08]', 'min-w-[280px]', 'text-[11px]']);
  });
});

const HEADER_BUTTON_KEYS = ['headerSearch', 'headerNotifications', 'headerSwitchLanguage'] as const;
const ENGLISH_BUTTON_LITERALS = ['Search', 'Notifications', 'Switch language'];

describe.each(['en', 'fr', 'ar'] as const)('the welcome header buttons in %s', locale => {
  it('name the search, notifications and language buttons in the language', () => {
    useAuthStore.setState({ user: { firstName: 'Salma', lastName: 'Ben Ali' } } as never);
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <DashboardWelcomeHeader establishment={null} />
      </NextIntlClientProvider>,
    );
    const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: 'dashboard' });

    const own = HEADER_BUTTON_KEYS.map(key => t(key));
    for (const name of own) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    // The English literals the buttons carried, where the language words them
    // otherwise (French also says Notifications).
    for (const literal of ENGLISH_BUTTON_LITERALS.filter(word => !own.includes(word))) {
      expect(screen.queryByRole('button', { name: literal })).toBeNull();
    }
  });
});
