import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { buildPageMetadata } from '@/lib/seo-metadata';

import type { Locale } from '@/i18n/config';

/**
 * The sign-in page is a client component, which cannot export metadata, so
 * this server layout gives it its own title instead of the homepage's. It
 * stays out of the index like the rest of (auth) (robots.txt lists it too).
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.loginMeta' });
  return buildPageMetadata({
    path: '/login',
    locale: locale as Locale,
    title: t('title'),
    description: t('description'),
    noIndex: true,
  });
}

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
