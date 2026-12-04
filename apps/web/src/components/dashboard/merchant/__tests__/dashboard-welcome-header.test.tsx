import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';

import { DashboardWelcomeHeader } from '../dashboard-welcome-header';

/**
 * The welcome header's avatar and rank pill. The photo was a bare `<img>`:
 * the full-size upload on every dashboard load, and a broken image for a host
 * the app does not serve. It now goes through `next/image` when the optimiser
 * may fetch the URL (the hosts in `image-remote-patterns.js`), and shows the
 * initials for any other URL. The pill was padded with physical `pl-`/`pr-`,
 * so its photo hugged the wrong edge in Arabic.
 */

jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMerchantRank: () => ({ data: { rank: 3 } }),
  useMonthlyGoal: () => ({ data: undefined }),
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
    expect(pill?.className).not.toMatch(/(^|\s)(pl|pr)-/u);
  });
});
