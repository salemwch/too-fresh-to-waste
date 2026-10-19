import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { buildPageMetadata } from '@/lib/seo-metadata';
import { LegalDocument } from '@/components/legal/legal-document';
import { CookieSettingsButton } from '@/components/legal/CookieSettingsButton';

import type { Locale } from '@/i18n/config';

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'legal.cookiePolicy' });
  return buildPageMetadata({
    path: '/cookie-policy',
    locale: locale as Locale,
    title: t('meta.title'),
    description: t('meta.description'),
  });
}

const CONTACT_EMAIL = 'support@toofreshtowaste.com';

/**
 * "How to Manage Cookies" in legal.cookiePolicy.sections. Pinned by
 * cookie-consent-messages.test.ts: the section at this index must be that one
 * in every locale.
 */
const MANAGE_SECTION = 2;

export default async function CookiePolicyPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'legal.cookiePolicy' });

  return (
    <LegalDocument
      locale={locale as Locale}
      document='cookiePolicy'
      contactEmail={CONTACT_EMAIL}
      // Where the policy says a choice can be changed: the control that does it.
      sectionAction={{
        section: MANAGE_SECTION,
        node: <CookieSettingsButton label={t('settingsButton')} />,
      }}
    />
  );
}
