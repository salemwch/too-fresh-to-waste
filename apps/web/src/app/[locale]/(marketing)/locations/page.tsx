import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { Header } from '@/components/layout';
import { Link } from '@/i18n/routing';
import { BreadcrumbSchema } from '@/components/seo/schemas';
import { getCanonicalUrl } from '@/config/seo.config';
import { locales, getLocaleConfig } from '@/i18n/config';
import { cities, t } from '@/content/locations';
import { composePageTitle } from '@/lib/page-title';

import type { Locale } from '@/i18n/config';
import { InkIcon, MARK_DURATION, markWordIn, marks } from '@/components/handdrawn';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

const PATH = '/locations';

interface LocationsPageProps {
  params: Promise<{ locale: string }>;
}

export function generateStaticParams() {
  return locales.map(locale => ({ locale }));
}

const COPY = {
  en: {
    title: 'Where We Operate in Tunisia - Anti-Waste Food by City',
    description:
      'Too Fresh To Waste rescues surplus food in Tunis, Sousse, Sfax, Monastir, Mahdia, Hammamet, Bizerte and Nabeul. Find surprise bags near you and save up to 90%.',
    heading: 'Cities we serve across Tunisia',
    headingMark: 'Tunisia',
    intro:
      'Too Fresh To Waste connects you with bakeries, restaurants, hotels and grocers that have good food left at the end of the day. Choose your city to see how food waste works locally and what a surprise bag typically contains.',
    cta: 'View city',
    listHeading: 'All cities',
  },
  fr: {
    title: 'Où Nous Opérons en Tunisie - Anti-Gaspi par Ville',
    description:
      "Too Fresh To Waste sauve les invendus à Tunis, Sousse, Sfax, Monastir, Mahdia, Hammamet, Bizerte et Nabeul. Trouvez des paniers surprise près de chez vous jusqu'à -90%.",
    heading: 'Les villes que nous couvrons en Tunisie',
    headingMark: 'Tunisie',
    intro:
      'Too Fresh To Waste vous met en relation avec les boulangeries, restaurants, hôtels et épiceries qui ont de la bonne nourriture invendue en fin de journée. Choisissez votre ville pour découvrir la situation locale et ce que contient généralement un panier surprise.',
    cta: 'Voir la ville',
    listHeading: 'Toutes les villes',
  },
  ar: {
    title: 'أين نعمل في تونس - مكافحة هدر الطعام حسب المدينة',
    description:
      'ينقذ Too Fresh To Waste الطعام الفائض في تونس وسوسة وصفاقس والمنستير والمهدية والحمامات وبنزرت ونابل. اعثر على سلال مفاجأة بالقرب منك.',
    heading: 'المدن التي نخدمها في تونس',
    headingMark: 'تونس',
    intro:
      'يربطك Too Fresh To Waste بالمخابز والمطاعم والفنادق والبقالات التي لديها طعام جيد غير مباع في نهاية اليوم. اختر مدينتك لمعرفة المزيد.',
    cta: 'عرض المدينة',
    listHeading: 'كل المدن',
  },
} as const;

export async function generateMetadata({ params }: LocationsPageProps): Promise<Metadata> {
  const { locale } = await params;
  const loc = locale as Locale;
  const copy = COPY[loc] ?? COPY.en;

  const alternateLanguages: Record<string, string> = {
    'x-default': getCanonicalUrl(PATH, 'en'),
  };
  locales.forEach(l => {
    alternateLanguages[getLocaleConfig(l).hreflang] = getCanonicalUrl(PATH, l);
  });

  return {
    title: { absolute: composePageTitle(copy.title) },
    description: copy.description,
    alternates: {
      canonical: getCanonicalUrl(PATH, loc),
      languages: alternateLanguages,
    },
    openGraph: {
      type: 'website',
      title: copy.title,
      description: copy.description,
      url: getCanonicalUrl(PATH, loc),
    },
  };
}

export default async function LocationsPage({ params }: LocationsPageProps) {
  const { locale } = await params;
  const loc = locale as Locale;
  const copy = COPY[loc] ?? COPY.en;

  setRequestLocale(locale);

  // ItemList tells Google this is the canonical index of the city cluster,
  // which helps it treat the children as a set rather than seven unrelated pages.
  const itemListSchema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: copy.heading,
    itemListElement: cities.map((city, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: t(city.name, loc),
      url: getCanonicalUrl(`/locations/${city.slug}`, loc),
    })),
  };

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/locations']}>
      <script
        type='application/ld+json'
        dangerouslySetInnerHTML={{ __html: JSON.stringify(itemListSchema) }}
      />
      <BreadcrumbSchema
        items={[
          { name: 'Home', url: getCanonicalUrl('/', loc) },
          { name: 'Locations', url: getCanonicalUrl(PATH, loc) },
        ]}
      />

      <Header />

      <main role='main'>
        <section
          className='bg-primary-500 px-lg py-4xl md:py-6xl'
          aria-labelledby='locations-heading'
        >
          <div className='mx-auto max-w-3xl text-center'>
            <h1 id='locations-heading' className='text-3xl font-bold text-white md:text-5xl'>
              {/* The hero's one mark, as on each city page: the copy lives in this
                  module, so the word is found in the heading rather than tagged. */}
              {markWordIn(
                copy.heading,
                copy.headingMark,
                marks.circled('gold', {
                  play: 'load',
                  delay: 400,
                  duration: MARK_DURATION.slowest,
                }),
              )}
            </h1>
            <p className='mt-2xl text-md leading-relaxed text-white/90 md:text-lg'>{copy.intro}</p>
          </div>
        </section>

        <section className='px-lg py-3xl md:py-4xl' aria-labelledby='city-list-heading'>
          <div className='mx-auto max-w-5xl'>
            <h2 id='city-list-heading' className='sr-only'>
              {copy.listHeading}
            </h2>
            <ul className='grid gap-lg sm:grid-cols-2 lg:grid-cols-3'>
              {cities.map((city, i) => (
                <li key={city.slug} className={`sr-up sr-d${(i % 3) + 1}`}>
                  <Link
                    href={`/locations/${city.slug}`}
                    className='block h-full rounded border border-border bg-card p-2xl transition-colors hover:border-primary-500'
                  >
                    <InkIcon name='pin' tone='green' className='mb-md size-8' />
                    <h3 className='text-lg font-semibold'>{t(city.name, loc)}</h3>
                    <p className='mt-xs text-sm text-muted-foreground'>{t(city.region, loc)}</p>
                    <p className='mt-md line-clamp-3 text-sm leading-relaxed text-muted-foreground'>
                      {t(city.intro, loc)}
                    </p>
                    <span className='mt-lg inline-block text-sm font-medium text-primary-500'>
                      {copy.cta}{' '}
                      <span aria-hidden='true' className='inline-block rtl:rotate-180'>
                        →
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </ClientMessages>
  );
}
