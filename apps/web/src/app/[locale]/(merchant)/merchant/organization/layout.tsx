'use client';

import { useTranslations } from 'next-intl';
import { Building2, Users } from 'lucide-react';
import { Link, usePathname } from '@/i18n/routing';
import { cn } from '@foodwaste/ui';

/** Each tab's label is `dashboard.organization.tabs.<key>`. */
const tabs = [
  { key: 'locations', href: '/merchant/organization', icon: Building2 },
  { key: 'members', href: '/merchant/organization/members', icon: Users },
] as const;

export default function OrganizationLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const t = useTranslations('dashboard.organization.tabs');

  return (
    <div className='space-y-2xl'>
      <div className='flex gap-xs border-b border-border'>
        {tabs.map(tab => {
          const isActive =
            tab.href === '/merchant/organization'
              ? pathname === tab.href
              : pathname.startsWith(tab.href);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                'flex items-center gap-sm px-lg py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors',
                isActive
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border',
              )}
            >
              <Icon className='size-4' />
              {t(tab.key)}
            </Link>
          );
        })}
      </div>
      {children}
    </div>
  );
}
