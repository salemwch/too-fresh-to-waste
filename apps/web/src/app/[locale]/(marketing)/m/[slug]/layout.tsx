import { setRequestLocale } from 'next-intl/server';

import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

import type { ReactNode } from 'react';

/**
 * Sends the store page's client messages from the segment layout, not the
 * page: the error boundary (`error.tsx`) renders inside this layout but in
 * place of the page, so only here does one provider cover both.
 */
export default async function StoreLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  // Keeps the route static (ISR): without it, reading messages here falls back to headers.
  setRequestLocale(locale);
  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/m/[slug]']}>{children}</ClientMessages>
  );
}
