import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { buildLocalizedPageMetadata, type LocalizedMeta } from '@/lib/seo-metadata';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

import type { Locale } from '@/i18n/config';

const PATH = '/companies';

const COPY: LocalizedMeta = {
  en: {
    title: 'For Companies - Corporate Food Waste Solutions in Tunisia',
    description:
      'Cut your food waste, hit your ESG targets and recover revenue on unsold stock. Too Fresh To Waste gives Tunisian companies measurable waste reduction with reporting built in.',
  },
  fr: {
    title: 'Entreprises - Solutions Anti-Gaspillage Alimentaire en Tunisie',
    description:
      "Réduisez votre gaspillage alimentaire, atteignez vos objectifs ESG et récupérez du chiffre d'affaires sur vos invendus. Une réduction mesurable avec reporting intégré.",
  },
  ar: {
    title: 'للشركات - حلول مكافحة هدر الطعام في تونس',
    description:
      'قلل هدر الطعام، حقق أهداف الاستدامة الخاصة بك، واسترد الإيرادات من المخزون غير المباع مع تقارير مدمجة.',
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return buildLocalizedPageMetadata(PATH, locale as Locale, COPY);
}

/**
 * Also sends the client page its translations (src/i18n/marketing-namespaces.ts):
 * the page is a client component, so this server layout is where it can be done.
 */
export default async function CompaniesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  // Keeps the route static: without it, reading messages here falls back to headers.
  setRequestLocale(locale);
  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/companies']}>
      {children}
    </ClientMessages>
  );
}
