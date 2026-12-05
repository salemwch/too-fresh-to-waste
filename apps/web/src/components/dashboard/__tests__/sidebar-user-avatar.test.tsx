import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { adminNavGroups, merchantNavItems } from '@/config/navigation.config';
import en from '@/messages/en.json';

import { AdminSidebar } from '../admin/admin-sidebar';
import { Sidebar } from '../sidebar';

/**
 * The signed-in user's photo at the foot of both sidebars was a raw <img>:
 * the full-size file on every page, unresized and uncached by the optimiser.
 * It now goes through next/image, and a URL the optimiser may not fetch (or
 * a photo that fails) shows the initials instead of a broken image.
 */

const SUPABASE_PHOTO = 'https://abc.supabase.co/storage/v1/object/public/uploads/users/salma.jpg';

let mockUser: Record<string, unknown> = {};
jest.mock('next/navigation', () => ({
  usePathname: () => '/en/admin/dashboard',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ logout: jest.fn() }) }));
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: { user: unknown }) => unknown) => select({ user: mockUser }),
}));
jest.mock('@/lib/notification-store', () => ({
  useNotificationStore: (select: (s: { unreadCount: number }) => unknown) =>
    select({ unreadCount: 0 }),
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useOfferStatusCount: () => ({ data: 0 }),
}));

beforeEach(() => {
  mockUser = {
    firstName: 'Salma',
    lastName: 'Ben Ali',
    email: 'salma@example.tn',
    role: 'admin',
    profileImage: SUPABASE_PHOTO,
  };
});

const SIDEBARS = [
  ['the admin sidebar', () => <AdminSidebar groups={adminNavGroups} collapsedGroups={[]} />],
  ['the merchant sidebar', () => <Sidebar items={merchantNavItems} />],
] as const;

function renderSidebar(ui: () => React.ReactElement) {
  render(
    <NextIntlClientProvider locale='en' messages={en} onError={() => undefined}>
      {ui()}
    </NextIntlClientProvider>,
  );
}

describe.each(SIDEBARS)('%s', (_name, ui) => {
  it('serves the photo through the image optimiser, at its drawn size', () => {
    renderSidebar(ui);

    const photo = screen.getByRole('img', { name: 'Salma' });
    // 30 px drawn: the optimiser's 1x / 2x widths, never the full-size file.
    expect(photo.getAttribute('src')).toMatch(/\/_next\/image\?url=.*&w=(32|64)&/u);
    expect(photo.getAttribute('src')).toContain(encodeURIComponent(SUPABASE_PHOTO));
    expect(photo).toHaveAttribute('width', '30');
  });

  it('shows the initials for a photo the optimiser may not fetch', () => {
    mockUser = { ...mockUser, profileImage: 'https://tracker.example.com/me.jpg' };
    renderSidebar(ui);

    expect(screen.queryByRole('img', { name: 'Salma' })).toBeNull();
    expect(screen.getByText('SB')).toBeInTheDocument();
  });

  it('shows the initials when the photo fails to load', () => {
    renderSidebar(ui);

    fireEvent.error(screen.getByRole('img', { name: 'Salma' }));

    expect(screen.queryByRole('img', { name: 'Salma' })).toBeNull();
    expect(screen.getByText('SB')).toBeInTheDocument();
  });
});
