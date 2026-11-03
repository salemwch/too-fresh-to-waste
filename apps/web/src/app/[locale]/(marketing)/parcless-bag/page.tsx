import type { Metadata } from 'next';
import { buildPageMetadata } from '@/lib/seo-metadata';

import type { Locale } from '@/i18n/config';
import { setRequestLocale } from 'next-intl/server';
import { Header } from '@/components/layout';
import ParclessBagClient from './_components/ParclessBagClient';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

// Scoped palette for this page only; see the header comment in the file.
import './parcless-bag.css';

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return buildPageMetadata({
    path: '/parcless-bag',
    locale: locale as Locale,
    title: 'Parcless Bag - Transformez vos surplus en revenus',
    description:
      'Le Parcless Bag transforme vos invendus et surplus de production en revenus réels, tout en réduisant votre empreinte environnementale et en nourrissant des familles tunisiennes.',
  });
}

export default async function ParclessBagPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/parcless-bag']}>
      {/* The hero's one-off entrances, for this page only. Its loops (the
          ticker, the floating badge) are Tailwind animations with a
          reduced-motion guard, not keyframes here. */}
      <style>{`
        @keyframes fadeUp    { from{opacity:0;transform:translateY(28px)} to{opacity:1;transform:none} }
        @keyframes fadeIn    { from{opacity:0} to{opacity:1} }
      `}</style>
      <Header />
      <ParclessBagClient />
    </ClientMessages>
  );
}
