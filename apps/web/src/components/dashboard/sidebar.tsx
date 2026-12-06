'use client';

import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { LogOut } from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';
import { cn } from '@foodwaste/ui';
import { useAuth } from '@/hooks/use-auth';
import { useAuthStore } from '@/lib/auth';
import { useNotificationStore } from '@/lib/notification-store';
import { useOfferStatusCount } from '@/hooks/use-merchant-dashboard';
import { resolveProfileImage } from '@/lib/media';
import { SidebarUserAvatar } from './sidebar-user-avatar';
import { UserRole } from '@foodwaste/shared';
import type { NavItem } from '@/config/navigation.config';

interface SidebarProps {
  items: NavItem[];
}

function getBadge(item: NavItem, unreadOrders: number, draftOffers: number): number | null {
  if (item.titleKey === 'orders' && unreadOrders > 0) return unreadOrders;
  if (item.titleKey === 'offers' && draftOffers > 0) return draftOffers;
  if (item.badge) return item.badge;
  return null;
}

export function Sidebar({ items }: SidebarProps) {
  const { logout } = useAuth();
  const t = useTranslations('dashboard');
  const tNav = useTranslations('dashboard.nav');
  const pathname = usePathname();
  const user = useAuthStore(s => s.user);
  const unreadOrderCount = useNotificationStore(s => s.unreadCount);
  const isMerchantOrLM = useAuthStore(
    s => s.user?.role === UserRole.MERCHANT || s.user?.role === UserRole.LOCATION_MANAGER,
  );
  const { data: draftOfferCount = 0 } = useOfferStatusCount('draft', isMerchantOrLM);

  const avatar = user
    ? resolveProfileImage(user.profileImage ?? undefined, user.avatar ?? undefined)
    : null;

  const mainItems = items.filter(i => i.titleKey !== 'settings');
  const settingsItem = items.find(i => i.titleKey === 'settings');

  return (
    <aside className='hidden xl:flex flex-col w-72 shrink-0 bg-primary-500 text-white px-[14px] py-[20px] sticky top-0 h-screen z-30'>
      {/* Brand — compact inline logo */}
      <div className='flex items-center gap-[10px] mb-[18px] px-[6px]'>
        <div className='h-[34px] w-[34px] shrink-0 grid place-items-center'>
          <Image
            src='/images/white-leaf-logo.png'
            alt='Too Fresh to Waste'
            width={34}
            height={34}
            className='object-contain'
          />
        </div>
        {/* One line, one size, one colour. It was split across two lines with
            "to Waste" at 11px in white/55, which read as a tagline under a
            product called "Too Fresh" rather than as the brand name. */}
        <div className='font-display text-[15px] font-semibold leading-tight'>
          Too Fresh to Waste
        </div>
      </div>

      {/* Navigation. It fits a laptop screen; on a shorter one it scrolls down
          rather than cutting the last items off (owner, 2026-12-06: Payments
          was cut). */}
      <nav className='flex-1 min-h-0 flex flex-col gap-[2px] overflow-y-auto overscroll-contain'>
        {mainItems.map(item => {
          const isActive = pathname.startsWith(item.href);
          const Icon = item.icon;
          const badge = getBadge(item, unreadOrderCount, draftOfferCount);
          const isPro =
            item.titleKey === 'esg' || item.titleKey === 'analytics' || item.titleKey === 'reviews';

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'relative flex items-center gap-[10px] px-[12px] py-[9px] rounded-xl text-[13px] transition-all',
                isActive
                  ? 'bg-white/[0.1] text-white'
                  : 'text-white/75 hover:text-white hover:bg-white/[0.06]',
              )}
            >
              {isActive && (
                <span className='absolute left-0 top-[7px] bottom-[7px] w-[3px] rounded-r-full bg-brand-coral' />
              )}
              <Icon size={16} className='shrink-0' />
              <span className='flex-1 truncate'>{tNav(item.titleKey)}</span>
              {isPro && (
                <span className='text-xs font-bold px-[5px] py-[2px] rounded border border-gold/50 text-gold leading-none shrink-0 tracking-wide'>
                  PRO
                </span>
              )}
              {badge !== null && (
                <span className='min-w-[18px] h-[18px] rounded-full bg-brand-coral text-white text-xs flex items-center justify-center font-medium px-[3px] shrink-0'>
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Bottom: settings, then the user with logout at the end of the same
          row, so the block takes one row less from the menu above (owner,
          2026-12-06). Logout keeps its label for screen readers and on hover. */}
      <div className='mt-sm pt-sm border-t border-white/10 flex flex-col gap-[2px]'>
        {settingsItem && (
          <Link
            href={settingsItem.href}
            className={cn(
              'flex items-center gap-[10px] px-[12px] py-[9px] rounded-xl text-[13px] transition-colors',
              pathname.startsWith(settingsItem.href)
                ? 'bg-white/[0.1] text-white'
                : 'text-white/75 hover:text-white hover:bg-white/[0.06]',
            )}
          >
            <settingsItem.icon size={16} className='shrink-0' />
            {tNav('settings')}
          </Link>
        )}

        <div className='flex items-center gap-[2px]'>
          {user && (
            <Link
              href='/merchant/profile'
              className='flex min-w-0 flex-1 items-center gap-[10px] px-[12px] py-[6px] rounded-xl hover:bg-white/[0.06] transition-colors group'
            >
              <SidebarUserAvatar src={avatar} firstName={user.firstName} lastName={user.lastName} />
              <div className='min-w-0 flex-1'>
                <div className='text-[13px] font-medium text-white truncate group-hover:text-white/90'>
                  {user.firstName} {user.lastName}
                </div>
                <div className='text-[11px] text-white/75 truncate'>{user.email}</div>
              </div>
            </Link>
          )}

          <button
            type='button'
            onClick={logout}
            aria-label={t('logout')}
            title={t('logout')}
            className={cn(
              'flex shrink-0 items-center justify-center gap-[10px] rounded-xl text-[13px] text-white/75 hover:text-white hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60',
              user ? 'size-10' : 'w-full px-[12px] py-[9px] justify-start',
            )}
          >
            <LogOut size={16} className='shrink-0' aria-hidden='true' />
            {!user && <span>{t('logout')}</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
