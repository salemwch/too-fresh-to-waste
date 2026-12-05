'use client';

import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';
import { adminNavGroups, merchantNavItems } from '@/config/navigation.config';
import { cn } from '@foodwaste/ui';

/** Each sidebar page's path, named as the sidebar names it (`dashboard.nav`). */
const NAV_KEYS: ReadonlyMap<string, string> = new Map([
  ['/admin', 'admin'],
  ['/merchant', 'merchant'],
  ...merchantNavItems.map(item => [item.href, item.titleKey] as const),
  ...adminNavGroups.flatMap(group => group.items).map(item => [item.href, item.titleKey] as const),
]);

/** Pages under a sidebar entry that have no entry of their own (`dashboard.breadcrumbs`). */
const SUBPAGE_KEYS = {
  '/admin/drivers/cash': 'cash',
  '/admin/donations/history': 'history',
  '/admin/drivers/reports/view': 'report',
  '/admin/voting/dashboard': 'liveVoting',
  '/admin/voting/winners': 'winners',
} as const;
type SubpagePath = keyof typeof SUBPAGE_KEYS;
const isSubpage = (path: string): path is SubpagePath => Object.hasOwn(SUBPAGE_KEYS, path);

interface Crumb {
  href: string;
  label: string;
}

export function Breadcrumbs() {
  const pathname = usePathname();
  const tNav = useTranslations('dashboard.nav');
  const t = useTranslations('dashboard.breadcrumbs');

  // This pathname carries no language prefix (`/admin/users`, not `/fr/admin/users`).
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length <= 1) return null;

  // A path with no known name (an id, a page added without one) is left out
  // rather than shown as a raw URL segment.
  const crumbs: Crumb[] = [];
  segments.forEach((_, index) => {
    const href = '/' + segments.slice(0, index + 1).join('/');
    const navKey = NAV_KEYS.get(href);
    if (navKey !== undefined && tNav.has(navKey)) crumbs.push({ href, label: tNav(navKey) });
    else if (isSubpage(href)) crumbs.push({ href, label: t(SUBPAGE_KEYS[href]) });
  });

  return (
    <nav aria-label={t('label')} className='flex items-center gap-xs text-sm text-muted-foreground'>
      {crumbs.map(({ href, label }, index) => {
        const isCurrent = href === pathname;
        return (
          <span key={href} className='flex items-center gap-xs'>
            {index > 0 && <ChevronRight className='h-3 w-3 rtl:rotate-180' aria-hidden='true' />}
            {isCurrent ? (
              <span aria-current='page' className={cn('text-foreground font-medium')}>
                {label}
              </span>
            ) : (
              <Link href={href} className='hover:text-foreground transition-colors'>
                {label}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}
