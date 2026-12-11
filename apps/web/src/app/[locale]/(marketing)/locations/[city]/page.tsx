import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { Header } from '@/components/layout';
import { Link } from '@/i18n/routing';
import { CircleMark, MARK_DURATION, markWordIn, marks } from '@/components/handdrawn';
import { FAQSchema, BreadcrumbSchema, ServiceAreaSchema } from '@/components/seo/schemas';
import { getCanonicalUrl } from '@/config/seo.config';
import { locales, getLocaleConfig } from '@/i18n/config';
import { CITY_PAGE_COPY, getCityBySlug, getCityStaticParams, t } from '@/content/locations';
import { composePageTitle } from '@/lib/page-title';

import type { Locale } from '@/i18n/config';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

interface CityPageProps {
  params: Promise<{ locale: string; city: string }>;
}

// Prerender all locale × city combinations at build time. These pages are pure
// static content, so serving them as cached HTML is both the fastest option and
// the one crawlers index most reliably.
export function generateStaticParams() {
  return getCityStaticParams(locales);
}

export async function generateMetadata({ params }: CityPageProps): Promise<Metadata> {
  const { locale, city: slug } = await params;
  const loc = locale as Locale;
  const city = getCityBySlug(slug);

  // The 404's own title (../../not-found.tsx), not the homepage's.
  if (!city) notFound();

  const path = `/locations/${city.slug}`;
  const alternateLanguages: Record<string, string> = {
    'x-default': getCanonicalUrl(path, 'en'),
  };
  locales.forEach(l => {
    alternateLanguages[getLocaleConfig(l).hreflang] = getCanonicalUrl(path, l);
  });

  const title = t(city.metaTitle, loc);
  const description = t(city.metaDescription, loc);

  return {
    title: { absolute: composePageTitle(title) },
    description,
    alternates: {
      canonical: getCanonicalUrl(path, loc),
      languages: alternateLanguages,
    },
    openGraph: {
      type: 'website',
      title,
      description,
      url: getCanonicalUrl(path, loc),
    },
  };
}

export default async function CityPage({ params }: CityPageProps) {
  const { locale, city: slug } = await params;
  const loc = locale as Locale;

  setRequestLocale(locale);

  const city = getCityBySlug(slug);
  if (!city) notFound();

  const cityName = t(city.name, loc);
  const copy = CITY_PAGE_COPY[loc] ?? CITY_PAGE_COPY.en;
  const nearbyCities = city.nearby
    .map(getCityBySlug)
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const faqItems = city.faqs.map(f => ({
    question: t(f.question, loc),
    answer: t(f.answer, loc),
  }));

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/locations/[city]']}>
      <ServiceAreaSchema city={city} locale={loc} />
      <FAQSchema items={faqItems} />
      <BreadcrumbSchema
        items={[
          { name: copy.breadcrumbHome, url: getCanonicalUrl('/', loc) },
          { name: copy.breadcrumbCities, url: getCanonicalUrl('/locations', loc) },
          { name: cityName, url: getCanonicalUrl(`/locations/${city.slug}`, loc) },
        ]}
      />

      <Header />

      <main role='main'>
        {/* Hero - the H1 and the answer-first paragraph a snippet can lift */}
        <section className='bg-primary-500 px-lg py-4xl md:py-6xl' aria-labelledby='city-heading'>
          <div className='mx-auto max-w-3xl text-center'>
            <p className='text-sm font-medium uppercase tracking-widest text-white/70'>
              {copy.eyebrow}
            </p>
            <h1 id='city-heading' className='mt-lg text-3xl font-bold text-white md:text-5xl'>
              {/* The loop goes round the one word each city page exists for. The
                  copy is in the data module, not the messages, so the name is
                  found in the heading rather than tagged (locations-marks test). */}
              {markWordIn(
                t(city.heading, loc),
                cityName,
                marks.circled('gold', {
                  play: 'load',
                  delay: 400,
                  duration: MARK_DURATION.slowest,
                }),
              )}
            </h1>
            <p className='mt-2xl text-md leading-relaxed text-white/90 md:text-lg'>
              {t(city.intro, loc)}
            </p>
          </div>
        </section>

        {/* Local context - the unique-value block that keeps this off the
            doorway-page pile */}
        <section className='px-lg py-3xl md:py-4xl' aria-labelledby='context-heading'>
          <div className='sr-up mx-auto max-w-3xl'>
            <h2 id='context-heading' className='text-2xl font-semibold md:text-3xl'>
              {copy.whyHeading(cityName)}
            </h2>
            <p className='mt-lg text-base leading-relaxed text-muted-foreground'>
              {t(city.localContext, loc)}
            </p>

            <h3 className='mt-6xl text-xl font-semibold'>{copy.bagHeading}</h3>
            <p className='mt-md text-base leading-relaxed text-muted-foreground'>
              {t(city.cuisine, loc)}
            </p>
          </div>
        </section>

        {/* Neighbourhoods - long-tail surface for "anti gaspi [quartier]" */}
        <section className='bg-muted px-lg py-3xl md:py-4xl' aria-labelledby='areas-heading'>
          <div className='sr-up mx-auto max-w-3xl'>
            <h2 id='areas-heading' className='text-2xl font-semibold md:text-3xl'>
              {copy.areasHeading(cityName)}
            </h2>
            <ul className='mt-2xl flex flex-wrap gap-sm'>
              {/*
                The first neighbourhood is ringed in pen: each list opens with
                the city's centre, where shops are densest (§19-E37). Static:
                city pages have no scroll reveal.
              */}
              {city.neighborhoods.map((area, i) => (
                <li
                  key={area.en}
                  className='rounded-full border border-border bg-card px-lg py-sm text-sm'
                >
                  {i === 0 ? <CircleMark tone='aqua'>{t(area, loc)}</CircleMark> : t(area, loc)}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* FAQ - rendered visibly so the FAQPage schema describes real content */}
        {faqItems.length > 0 && (
          <section className='px-lg py-3xl md:py-4xl' aria-labelledby='faq-heading'>
            <div className='sr-up mx-auto max-w-3xl'>
              <h2 id='faq-heading' className='text-2xl font-semibold md:text-3xl'>
                {copy.faqHeading(cityName)}
              </h2>
              <dl className='mt-4xl space-y-2xl'>
                {faqItems.map(item => (
                  <div key={item.question} className='border-b border-border pb-2xl'>
                    <dt className='text-md font-semibold'>{item.question}</dt>
                    <dd className='mt-sm text-base leading-relaxed text-muted-foreground'>
                      {item.answer}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        )}

        {/* Internal linking - distributes authority across the city cluster
            instead of letting each page sit orphaned */}
        {nearbyCities.length > 0 && (
          <section className='bg-muted px-lg py-3xl md:py-4xl' aria-labelledby='nearby-heading'>
            <div className='sr-up mx-auto max-w-3xl'>
              <h2 id='nearby-heading' className='text-2xl font-semibold md:text-3xl'>
                {copy.nearbyHeading}
              </h2>
              <ul className='mt-2xl grid gap-lg sm:grid-cols-3'>
                {nearbyCities.map(nearby => (
                  <li key={nearby.slug}>
                    <Link
                      href={`/locations/${nearby.slug}`}
                      className='block rounded border border-border bg-card p-lg transition-colors hover:border-primary-500'
                    >
                      <span className='text-md font-semibold'>{t(nearby.name, loc)}</span>
                      <span className='mt-xs block text-sm text-muted-foreground'>
                        {t(nearby.region, loc)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className='mt-4xl text-sm'>
                <Link href='/locations' className='underline hover:text-primary-500'>
                  {copy.allCities}
                </Link>
              </p>
            </div>
          </section>
        )}
      </main>
    </ClientMessages>
  );
}
