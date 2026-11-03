import type { Metadata } from 'next';
import { buildPageMetadata } from '@/lib/seo-metadata';
import { setRequestLocale } from 'next-intl/server';
import { getTranslations } from 'next-intl/server';
import { Header } from '@/components/layout';
import { WebPageSchema, BreadcrumbSchema } from '@/components/seo/schemas';
import { getCanonicalUrl } from '@/config/seo.config';
import type { Locale } from '@/i18n/config';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { InkIcon, Postmark, type InkIconName } from '@/components/handdrawn';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

/** One drawing per contact card, paired by index with `cards` in the messages. */
const CARD_ICONS: readonly InkIconName[] = ['envelope', 'chat'];

interface ContactPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: ContactPageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'contact' });
  return buildPageMetadata({
    path: '/contact',
    locale: locale as Locale,
    title: t('meta.title'),
    description: t('meta.description'),
  });
}

export default async function ContactPage({ params }: ContactPageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'contact' });

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/contact']}>
      <WebPageSchema
        type='ContactPage'
        name='Contact Too Fresh To Waste'
        description='Get in touch with the Too Fresh To Waste team. We are here to help consumers, merchants, and partners.'
        url={getCanonicalUrl('/contact', locale as Locale)}
      />
      <BreadcrumbSchema
        items={[
          { name: 'Home', url: getCanonicalUrl('/', locale as Locale) },
          { name: 'Contact', url: getCanonicalUrl('/contact', locale as Locale) },
        ]}
      />
      <Header />
      <main className='min-h-screen bg-brand-cream'>
        {/* Hero */}
        <section className='bg-primary-500 pt-32 pb-4xl px-lg'>
          <div className='max-w-4xl mx-auto text-center'>
            <h1 className='text-4xl md:text-5xl font-bold text-white mb-md'>{t('hero.title')}</h1>
            <p className='text-white/75 text-base md:text-lg'>{t('hero.subtitle')}</p>
          </div>
        </section>

        {/* Content */}
        {/* grid-cols-1, not the implicit track: an auto track grows to the
            unbreakable email address and scrolls a 320px phone sideways. */}
        <section className='max-w-5xl mx-auto px-lg py-4xl grid grid-cols-1 md:grid-cols-2 gap-4xl'>
          {/* Provider card */}
          <div className='bg-white rounded-2xl shadow-sm border border-gray-100 p-4xl'>
            <p className='text-sm font-bold uppercase tracking-widest text-primary-500/75 mb-lg'>
              {t('provider.title')}
            </p>
            <h2 className='text-2xl font-bold text-gray-900 mb-2xl'>{t('provider.name')}</h2>
            <div className='space-y-sm text-gray-600 text-sm'>
              <div className='flex items-start gap-md'>
                <InkIcon name='pin' tone='green' className='size-6' />
                <span>
                  {t('provider.address')}, {t('provider.zip')} {t('provider.city')},{' '}
                  {t('provider.country')}
                </span>
              </div>
            </div>
            {/*
              The registered address again, as a stamp (DESIGN.md §13.16). Built
              from the same keys as the line above, so the two cannot disagree.
              In flow at the end of the card, so it never covers the address at
              any width.
            */}
            <Postmark
              ring={`${t('provider.city')} · ${t('provider.zip')} · ${t('provider.country')} ·`.toLocaleUpperCase(
                locale,
              )}
              center={t('provider.address')}
              tone='green'
              className='mt-lg ms-auto block size-24'
            />
          </div>

          {/* Contact cards */}
          <div className='space-y-lg'>
            {(['0', '1'] as const).map(i => (
              <div
                key={i}
                className='bg-white rounded-2xl shadow-sm border border-gray-100 p-2xl flex items-start gap-lg'
              >
                <InkIcon
                  name={CARD_ICONS[Number(i)] ?? 'envelope'}
                  tone='green'
                  className='size-10'
                />
                <div className='min-w-0'>
                  <p className='font-semibold text-gray-900 mb-xxs'>{t(`cards.${i}.title`)}</p>
                  <a
                    href={`mailto:${t(`cards.${i}.email`)}`}
                    className='break-words text-primary-500 font-medium text-sm hover:underline'
                  >
                    {t(`cards.${i}.email`)}
                  </a>
                  <p className='text-primary-500/75 text-sm mt-xs'>{t(`cards.${i}.desc`)}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </ClientMessages>
  );
}
