import * as Sentry from '@sentry/nextjs';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import { ClientMessages } from '@/components/i18n/ClientMessages';
import { Header } from '@/components/layout';
import { BreadcrumbSchema, DonateActionSchema, OrganizationSchema } from '@/components/seo/schemas';
import { getCanonicalUrl } from '@/config/seo.config';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';
import { fetchDonationGoals } from '@/lib/public-api';
import { buildPageMetadata } from '@/lib/seo-metadata';

import { GoalsSection } from './_components/GoalsSection';
import { LetterSection } from './_components/LetterSection';
import { PartnersSection } from './_components/PartnersSection';
import { ThanksSection } from './_components/ThanksSection';

import type { Locale } from '@/i18n/config';
import type { DonationGoalProgress } from '@foodwaste/shared';
import type { Metadata } from 'next';

interface HumanityMissionPageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Rebuilt every five minutes, as often as it reads the goals
 * (`DONATION_GOALS_REVALIDATE_SECONDS`; a segment option must be a literal,
 * and `page.test.tsx` holds the two equal). Below the marketing layout's day,
 * so a gift shows on its bar within minutes.
 */
export const revalidate = 300;

export async function generateMetadata({ params }: HumanityMissionPageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'humanityMission' });
  return buildPageMetadata({
    path: '/humanity-mission',
    locale: locale as Locale,
    title: t('meta.title'),
    description: t('meta.description'),
  });
}

/**
 * The goals' live rounds, or null when the API cannot be read: the page still
 * renders (the goals without amounts), and the failure goes to Sentry rather
 * than to the reader.
 */
async function loadGoals(): Promise<DonationGoalProgress[] | null> {
  try {
    const goals = await fetchDonationGoals();
    return goals;
  } catch (error) {
    Sentry.captureException(error);
    return null;
  }
}

/**
 * The Humanity Mission page, as the owner approved it (2026-12-11): the
 * founder's letter, the five goals with their live bars, his thank-you, and
 * the businesses that make it possible. The Heroes block under it is the
 * marketing layout's.
 */
export default async function HumanityMissionPage({ params }: HumanityMissionPageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const pendingGoals = loadGoals();
  const t = await getTranslations({ locale, namespace: 'humanityMission' });
  const goals = await pendingGoals;
  // Each section reads its own messages; awaited here, as `StorePage` does,
  // so the page is one server render and its tests render the real sections.
  const [letter, goalCards, thanks, partners] = await Promise.all([
    LetterSection({ locale }),
    GoalsSection({ locale, goals }),
    ThanksSection({ locale }),
    PartnersSection({ locale }),
  ]);

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/humanity-mission']}>
      <OrganizationSchema locale={locale as Locale} />
      <DonateActionSchema description={t('meta.description')} />
      <BreadcrumbSchema
        items={[
          { name: 'Home', url: getCanonicalUrl('/', locale as Locale) },
          { name: t('breadcrumb'), url: getCanonicalUrl('/humanity-mission', locale as Locale) },
        ]}
      />
      <Header />

      <main className='min-h-screen bg-cream text-primary-500'>
        {letter}
        {goalCards}
        {thanks}
        {partners}
      </main>
    </ClientMessages>
  );
}
