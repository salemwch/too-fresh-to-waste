import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { buildPageMetadata } from '@/lib/seo-metadata';

import type { Locale } from '@/i18n/config';

/**
 * The sign-up page is a client component, which cannot export metadata, so
 * this server layout gives it its own title instead of the homepage's. It
 * stays out of the index as before: the (merchant-onboarding) layout is
 * noindex, robots.txt disallows it and the sitemap does not list it.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'merchantSignup.meta' });
  return buildPageMetadata({
    path: '/merchant-signup',
    locale: locale as Locale,
    title: t('title'),
    description: t('description'),
    noIndex: true,
  });
}

export default function MerchantSignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
