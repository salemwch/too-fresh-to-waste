import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { Header } from '@/components/layout';
import { buildLocalizedPageMetadata } from '@/lib/seo-metadata';
import type { Locale } from '@/i18n/config';

import HeroesWallClient from './_components/HeroesWallClient';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return buildLocalizedPageMetadata('/heroes', locale as Locale, {
    en: {
      title: 'Heroes Wall - the people rescuing food in Tunisia',
      description:
        'Meet the neighbours who rescue unsold food from local shops, one surprise bag at a time. Everyone on the wall chose to be there.',
    },
    fr: {
      title: 'Mur des héros - ils sauvent des repas en Tunisie',
      description:
        'Découvrez les voisins qui sauvent les invendus des commerces, un panier surprise à la fois. Chaque personne sur le mur a choisi d’y être.',
    },
    ar: {
      title: 'جدار الأبطال - من ينقذون الطعام في تونس',
      description:
        'تعرّف على الجيران الذين ينقذون الطعام غير المباع من المحلات، كيسًا مفاجئًا بعد كيس. كل من على الجدار اختار أن يكون هناك.',
    },
  });
}

export default async function HeroesPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/heroes']}>
      <Header />
      <HeroesWallClient />
    </ClientMessages>
  );
}
