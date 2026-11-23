import { useTranslations } from 'next-intl';
import { setRequestLocale, getTranslations } from 'next-intl/server';
import Image from 'next/image';
import type { Metadata } from 'next';
import { Header } from '@/components/layout';
import {
  Section2,
  Section3Animated,
  Section4,
  Section5,
  InfiniteMarquee,
  AudienceSplit,
  Rewards,
} from '@/components/sections';
import { HashScrollHandler } from '@/components/HashScrollHandler';
import { CircleMark, HandNote, MARK_DURATION } from '@/components/handdrawn';
import { AppDownloadButton } from '@/components/sections/AppDownloadButton';
import { Link } from '@/i18n/routing';
import type { Locale } from '@/i18n/config';
import { locales, getLocaleConfig } from '@/i18n/config';
import { OrganizationSchema, WebSiteSchema, FAQSchema } from '@/components/seo/schemas';
import { getCanonicalUrl, getLocaleSeoMetadata } from '@/config/seo.config';
import { composePageTitle } from '@/lib/page-title';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';

interface HomePageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const loc = locale as Locale;
  const localeMetadata = getLocaleSeoMetadata(loc);

  const alternateLanguages: Record<string, string> = {};
  locales.forEach(l => {
    alternateLanguages[getLocaleConfig(l).hreflang] = getCanonicalUrl('/', l);
  });
  alternateLanguages['x-default'] = getCanonicalUrl('/', 'en');

  return {
    title: { absolute: composePageTitle(localeMetadata.title) },
    description: localeMetadata.description,
    alternates: {
      canonical: getCanonicalUrl('/', loc),
      languages: alternateLanguages,
    },
  };
}

export default async function HomePage({ params }: HomePageProps) {
  const { locale } = await params;

  // Enable static rendering
  setRequestLocale(locale);

  // FAQPage schema for the questions Section5 renders below. Read from the same
  // translation keys the component uses, so the markup can never describe
  // questions that are not actually on the page — which is what earns the
  // rich result and what gets it revoked if it drifts.
  const tFaq = await getTranslations({ locale, namespace: 'section5' });
  const faqItems = (['faq1', 'faq2', 'faq3', 'faq4'] as const).map(key => ({
    question: tFaq(`faqs.${key}.question`),
    answer: tFaq(`faqs.${key}.answer`)
      .replace(/\s*\n\s*/g, ' ')
      .trim(),
  }));

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['/']}>
      <OrganizationSchema locale={locale as Locale} />
      <WebSiteSchema locale={locale as Locale} />
      <FAQSchema items={faqItems} />
      <HashScrollHandler />
      <Header />

      <main role='main'>
        {/* Hero Section with 3D Phone Mockups */}
        <HeroSection />

        {/* Two doorways, before the page starts addressing one audience only */}
        <AudienceSplit />

        {/* Section 2: App Introduction with Download Buttons */}
        <Section2 />

        {/* Section 3: Why Use Too Fresh To Waste - Animated "Cycle of Good" */}
        <Section3Animated />

        {/* Section 4: How it works, three tickets */}
        <Section4 />

        {/* Points and prizes, on their own under the steps */}
        <Rewards />

        {/* Section 5: FAQ - Frequently Asked Questions */}
        <Section5 />

        {/* Infinite Marquee - Features Ticker */}
        <InfiniteMarquee />
      </main>
    </ClientMessages>
  );
}

/**
 * Phone screens in the 3D fan, back to front. The centre one is the LCP
 * candidate on most viewports, so only it is fetched at high priority; the
 * side ones load eagerly (they are on the first screen) without competing.
 * `altKey` names each screen under `hero.phoneAlt`.
 */
const HERO_PHONES = [
  {
    src: '/images/community-impact.webp',
    altKey: 'community',
    className: 'w-28 md:w-36 lg:w-44 h-auto opacity-90',
    sizes: '(max-width: 768px) 112px, (max-width: 1024px) 144px, 176px',
    transform:
      'perspective(1500px) rotateY(-20deg) translateX(-40px) translateZ(-100px) scale(0.85)',
    zIndex: 10,
    shadow: { bottom: '-15px', width: '80%', height: '12px', blur: '8px', alpha: 0.7 },
    lead: false,
  },
  {
    src: '/images/onboarding-ready.webp',
    altKey: 'onboarding',
    className: 'w-36 md:w-44 lg:w-52 h-auto',
    sizes: '(max-width: 768px) 144px, (max-width: 1024px) 176px, 208px',
    transform: 'perspective(1500px) rotateY(0deg) translateZ(80px) scale(1)',
    zIndex: 20,
    shadow: { bottom: '-18px', width: '85%', height: '16px', blur: '10px', alpha: 0.8 },
    lead: true,
  },
  {
    src: '/images/home-feed.webp',
    altKey: 'home',
    className: 'w-28 md:w-36 lg:w-44 h-auto opacity-90',
    sizes: '(max-width: 768px) 112px, (max-width: 1024px) 144px, 176px',
    transform: 'perspective(1500px) rotateY(20deg) translateX(40px) translateZ(-100px) scale(0.85)',
    zIndex: 10,
    shadow: { bottom: '-15px', width: '80%', height: '12px', blur: '8px', alpha: 0.7 },
    lead: false,
  },
] as const;

/*
 * No `dir` and no per-locale font here: the locale layout sets `<html dir>`,
 * and `font-heading`'s stack carries Noto Sans Arabic (web.md rule 9).
 */
function HeroSection() {
  const t = useTranslations('hero');

  return (
    /*
     * The section fills the first screen so nothing from the block below
     * shows through on load. `svh` rather than `vh`: mobile browsers measure
     * `vh` against the viewport with the address bar hidden, which leaves a
     * strip of the next section visible until the user scrolls.
     */
    <section
      id='hero'
      className='bg-primary-500 relative flex min-h-[100svh] items-center overflow-hidden px-lg py-3xl md:py-4xl lg:py-6xl'
      aria-labelledby='hero-heading'
    >
      <div className='mx-auto grid w-full max-w-6xl items-center gap-6xl lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-14'>
        {/* ── Copy column ── */}
        <div className='text-center font-sans lg:text-start'>
          <h1
            id='hero-heading'
            className='font-heading text-white drop-shadow-md'
            style={{
              fontSize: 'clamp(2rem, 5.2vw, 3.5rem)',
              lineHeight: 1.08,
              letterSpacing: '-0.02em',
            }}
          >
            {/*
              The loop lands on the one word the headline hangs on, and draws
              itself once on load - the hero has no scroll reveal to wait for.
              `slowest`, per §8.1, because this is the hero.
            */}
            {t.rich('headline', {
              circled: chunks => (
                <CircleMark tone='gold' play='load' delay={400} duration={MARK_DURATION.slowest}>
                  {chunks}
                </CircleMark>
              ),
            })}
          </h1>

          {/* Body size (§3.4) at every width: 12px is the caption role. */}
          <p className='mt-lg max-w-xl text-white/80 text-base leading-relaxed lg:mx-0 mx-auto'>
            {t('subheadline')}
          </p>

          {/*
            Objection handling, ranked rather than listed.

            This was three bullets at the same 12px and the same 75% white, so
            nothing won and nothing was read - DESIGN.md §14.1: if two things
            look equally important, neither is. The merchant's single strongest
            reason to keep reading is the number, so the number becomes a
            figure and everything else becomes support.

            Size and weight carry the rank, per §14.1, with gold only
            reinforcing it - gold is the accent for the dark ground (§2.4) and
            the one colour that holds on this teal.

            The stat stays deliberately below the h1's clamp ceiling. Out-sizing
            the headline would give the section two primaries.

            Claims removed: "you set the price and the quantity" (true but
            inert - nobody chooses a marketplace for it) and the earlier 81/19
            split, which no single order looks like any more.
          */}
          {/*
            From `sm` the note hangs a quarter of its height below the label
            and reached 1-3px into the line under it at every width in every
            locale (tests/visual/handdrawn.spec.ts); `lg` spacing clears it.
            Phones keep `md`: their note is in flow.
          */}
          <div className='mt-2xl flex flex-col items-center gap-md sm:gap-lg lg:items-start'>
            <p className='flex flex-wrap items-baseline justify-center gap-x-sm gap-y-xxs lg:justify-start'>
              <span
                className='font-heading text-secondary leading-none tabular-nums'
                style={{ fontSize: 'clamp(1.75rem, 3.6vw, 2.5rem)', letterSpacing: '-0.02em' }}
              >
                {t('trust.shareValue')}
              </span>
              {/*
                From `sm` the note hangs off the label's end, outside the flow,
                so it never moves the stat or the line under it (§13.14 Layout).
                It sits a quarter of its height below centre (owner, 2026-10-21):
                centred, its words rode above the label's line.
              */}
              <span className='relative text-sm text-white md:text-base'>
                {t('trust.shareLabel')}
                <HandNote
                  label={t('trust.note')}
                  tone='gold'
                  arrow='back'
                  play='load'
                  delay={1200}
                  className='absolute start-full top-1/2 ms-xs hidden -translate-y-1/4 sm:flex'
                />
              </span>
            </p>
            {/*
              Phones: the stat line is centred with no room beside it, so the
              same note sits on its own line under it, in flow, curling up onto
              the label (§13.13 Responsive), the way the rollout map's note
              does. In flow it cannot overflow a 360px screen.
            */}
            <HandNote
              label={t('trust.note')}
              tone='gold'
              arrow='up'
              play='load'
              delay={1200}
              className='-mt-xs sm:hidden'
            />

            <ul className='flex flex-wrap justify-center gap-x-xl gap-y-sm lg:justify-start'>
              {(['marketing', 'supplies'] as const).map(key => (
                <li key={key} className='flex items-center gap-sm text-white/75 text-sm'>
                  <span
                    aria-hidden='true'
                    className='bg-secondary size-1.5 shrink-0 rounded-full'
                  />
                  {t(`trust.${key}`)}
                </li>
              ))}
            </ul>
          </div>

          {/*
            From `sm` the download note hangs under its button outside the flow,
            so the hero's vertical centring did not count it and it fell below
            the first screen on a laptop. `pb-3xl` reserves its height, and the
            gap above the buttons is `2xl`, not `4xl` (owner, 2026-10-21).
          */}
          <div className='mt-2xl flex w-full flex-col items-stretch gap-md sm:flex-row sm:justify-center sm:pb-3xl lg:justify-start'>
            <Link
              href='/merchant-signup'
              className='bg-secondary text-secondary-foreground hover:bg-white rounded-full px-3xl py-3.5 text-center text-sm font-bold tracking-wide whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-primary-500 transition-all duration-300 hover:scale-105 sm:text-base'
              aria-label={t('cta.merchant')}
            >
              {t('cta.merchant')}
            </Link>
            {/*
              The note hangs under the download button, outside the link,
              curling up onto it (§13.14 Layout). Aligned to the button's end so
              it never runs past it, at any width. It names the app, not the
              merchant offer beside it, which is a paid subscription. From `sm`
              it is pinned under the button, outside the flow; on phones, where
              the buttons stack full width, it takes its own line under the
              button instead (§13.13 Responsive).
            */}
            <span className='relative flex flex-col'>
              <AppDownloadButton
                className='hover:text-primary-500 rounded-full border-[0.5px] border-white px-3xl py-3.5 text-center text-sm font-bold tracking-wide whitespace-nowrap text-white outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-primary-500 transition-all duration-300 hover:scale-105 hover:bg-white sm:text-base'
                aria-label={t('cta.download')}
              >
                {t('cta.download')}
              </AppDownloadButton>
              <HandNote
                label={t('downloadNote')}
                tone='gold'
                arrow='up'
                play='load'
                delay={1700}
                className='mt-xs self-end sm:absolute sm:end-0 sm:top-full'
              />
            </span>
          </div>
        </div>

        {/* ── Phone column ── */}
        <div
          className='flex items-start justify-center'
          style={{ perspective: '1500px', perspectiveOrigin: 'center center' }}
        >
          {HERO_PHONES.map(phone => (
            <div
              key={phone.src}
              className='relative transition-all duration-150 ease-out hover:scale-105'
              style={{
                transform: phone.transform,
                transformStyle: 'preserve-3d',
                zIndex: phone.zIndex,
              }}
            >
              <div className='relative'>
                <Image
                  src={phone.src}
                  alt={t(`phoneAlt.${phone.altKey}`)}
                  width={390}
                  height={844}
                  sizes={phone.sizes}
                  className={phone.className}
                  loading='eager'
                  {...(phone.lead ? { fetchPriority: 'high' as const } : {})}
                />
                <div
                  className='absolute left-1/2 -translate-x-1/2'
                  style={{
                    bottom: phone.shadow.bottom,
                    width: phone.shadow.width,
                    height: phone.shadow.height,
                    background: `radial-gradient(ellipse, rgba(0, 0, 0, ${phone.shadow.alpha}) 0%, rgba(0, 0, 0, ${phone.shadow.alpha / 2}) 50%, transparent 80%)`,
                    filter: `blur(${phone.shadow.blur})`,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
