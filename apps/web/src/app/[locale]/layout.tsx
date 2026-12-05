import type { Metadata, Viewport } from 'next';
import { Aref_Ruqaa, Caveat, Comfortaa, Noto_Sans_Arabic, Quicksand } from 'next/font/google';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { locales, type Locale, getLocaleConfig } from '@/i18n/config';
import { themeInitScript } from '@/lib/theme-script';
import { BRAND_PRIMARY_HEX } from '@/lib/brand-colors';
import { buildFontStacks } from '@/lib/font-stacks';
import { seoConfig, getLocaleSeoMetadata } from '@/config/seo.config';
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';
import { GoogleAnalytics } from '@/components/GoogleAnalytics';
import { AppProviders } from '@/components/providers/app-providers';
import { ChunkErrorBoundary } from '@/components/providers/chunk-error-boundary';
import { ROOT_NAMESPACES } from '@/i18n/root-namespaces';
import { pickMessages } from '@/lib/pick-messages';
import { CookieConsentWrapper } from '@/components/CookieConsentWrapper';
import '../globals.css';

/*
 * Two faces for the whole product, both rounded geometric sans: Comfortaa for
 * headings, Quicksand for everything else. They replace Inter, Playfair and
 * Fraunces, which between them made the site read as three different products.
 *
 * Neither carries Arabic glyphs, so Noto Sans Arabic is in every stack. The
 * stacks are built from these families in lib/font-stacks.ts and set on <html>
 * (DESIGN.md §3.1): web faces first, their fallbacks after, generics last.
 *
 * No `fallback` option on any of them. It replaces the size-matched fallback
 * face next/font generates (adjustFontFallback): with one, the build emitted no
 * "Quicksand Fallback" at all, and its system-ui sat in front of Noto Sans
 * Arabic, so Arabic text rendered in Segoe UI on Windows (2026-10-20).
 *
 * Both are preloaded, and that was measured, not assumed (home page, Lighthouse
 * 13.5, DevTools throttling, 3 runs, 2026-10-27). Without the preloads the
 * stylesheet arrived 250 ms sooner and LCP fell 2.13 -> 1.90 s, but each face
 * then landed after first paint and forced its own full-page layout (130-230 ms
 * on a throttled phone): TBT rose ~400 ms, the text visibly swapped, and the
 * score fell. Preloaded, they arrive with the stylesheet and are laid out once.
 */

// Body text.
const quicksand = Quicksand({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-quicksand',
  adjustFontFallback: true,
  preload: true,
});

// Headings.
const comfortaa = Comfortaa({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-comfortaa',
  adjustFontFallback: true,
  preload: true,
});

// Arabic font (Noto Sans Arabic) for Arabic locale
const notoSansArabic = Noto_Sans_Arabic({
  subsets: ['arabic'],
  display: 'swap',
  variable: '--font-noto-arabic',
  adjustFontFallback: true,
  // preload: false - Arabic is only needed on the ar locale; preloading it on
  // every page (en/fr) causes "preloaded resource not used" console warnings.
  preload: false,
});

// Hand-drawn annotation only (DESIGN.md §3.1, §13.13): Caveat for Latin,
// Aref Ruqaa (the everyday handwritten Arabic style) for Arabic. Never headings
// or UI copy. Not preloaded, although the homepage hero now has a note above
// the fold (sm and up): that note fades in 1.2s after load and is absolutely
// positioned, so a late font swap changes its glyphs but moves nothing, while
// preloading would put a decorative face in the LCP race on every page.
// unicode-range keeps Aref Ruqaa off en/fr pages entirely.
const caveat = Caveat({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--font-caveat',
  preload: false,
});

const arefRuqaa = Aref_Ruqaa({
  weight: '700',
  subsets: ['arabic'],
  display: 'swap',
  variable: '--font-aref-ruqaa',
  preload: false,
});

// Generate static params for all locales
export function generateStaticParams() {
  return locales.map(locale => ({ locale }));
}

// Viewport configuration
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  // A meta tag: no stylesheet reaches it (DESIGN.md §19-E11).
  themeColor: BRAND_PRIMARY_HEX,
  interactiveWidget: 'resizes-content',
};

// Generate metadata based on locale
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const localeMetadata = getLocaleSeoMetadata(locale as Locale);

  return {
    metadataBase: new URL(seoConfig.url),

    // Basic metadata
    title: {
      default: localeMetadata.title,
      template: localeMetadata.titleTemplate,
    },
    description: localeMetadata.description,
    keywords: localeMetadata.keywords,
    authors: [{ name: seoConfig.siteName, url: seoConfig.url }],
    creator: seoConfig.siteName,
    publisher: seoConfig.siteName,

    // No `alternates` here: a canonical and hreflang belong to each page
    // (buildPageMetadata). As a layout default they pointed every page without
    // its own at the homepage, including every 404, telling search engines the
    // page was a duplicate of the homepage (2026-10-15).

    // Open Graph (Facebook, LinkedIn, Messenger, WhatsApp)
    openGraph: {
      type: 'website',
      locale: localeMetadata.ogLocale,
      alternateLocale: locales
        .filter(l => l !== locale)
        .map(l => getLocaleSeoMetadata(l as Locale).ogLocale),
      // No `url`: each page sets its own og:url (buildPageMetadata). As a
      // default it named the homepage on every page without one, 404s included.
      siteName: seoConfig.siteName,
      title: localeMetadata.title,
      description: localeMetadata.description,
      images: [
        {
          url: seoConfig.ogImage,
          width: 1200,
          height: 630,
          alt: seoConfig.ogImageAlt[locale as Locale] ?? seoConfig.ogImageAlt.en,
        },
      ],
    },

    // Twitter / X
    twitter: {
      card: seoConfig.twitterCard,
      title: localeMetadata.title,
      description: localeMetadata.description,
      creator: seoConfig.twitterHandle,
      site: seoConfig.twitterHandle,
      images: [seoConfig.ogImage],
    },

    // Robots: preview sizes only. No index/follow: their absence already means
    // "index, follow", and stating them here put "index, follow" beside the
    // "noindex" Next.js gives every 404. Private groups set NOINDEX_METADATA.
    robots: {
      googleBot: {
        'max-video-preview': -1,
        'max-image-preview': 'large',
        'max-snippet': -1,
      },
    },

    // Icons
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: '48x48', type: 'image/x-icon' },
        { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
        { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
        { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
      apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    },

    // Manifest
    manifest: '/site.webmanifest',

    // Verification (add codes when available)
    verification: {
      google: seoConfig.verification.google,
      other: {
        'msvalidate.01': seoConfig.verification.bing ?? '',
      },
    },

    // Category
    category: 'Food & Beverage',
  };
}

interface LocaleLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

export default async function LocaleLayout({ children, params }: LocaleLayoutProps) {
  const { locale } = await params;

  // Validate locale
  if (!locales.includes(locale as Locale)) {
    notFound();
  }

  // Enable static rendering
  setRequestLocale(locale);

  // Each route-group layout provides its own filtered NextIntlClientProvider.
  // The root provider carries only ROOT_NAMESPACES (the failure page of
  // ChunkErrorBoundary, which sits above the route groups) and otherwise
  // supplies locale / timezone / formats to AppProviders. This keeps out the
  // 38 KB JSON payload that was previously embedded in every page's HTML
  // regardless of which namespaces that page actually needed.
  const rootMessages = pickMessages(await getMessages(), ROOT_NAMESPACES);

  // Get locale configuration for RTL support
  const currentLocaleConfig = getLocaleConfig(locale as Locale);
  const isRTL = currentLocaleConfig.direction === 'rtl';

  /*
   * Every locale gets every font variable, Arabic included.
   *
   * The stacks (lib/font-stacks.ts) are built from these, and a var() pointing at
   * an undefined custom property makes the whole font-family declaration
   * invalid at computed-value time - the browser then falls back to its own
   * default, which is Times New Roman. Defining it only on the ar locale meant
   * English and French rendered every heading and every paragraph in a serif
   * nobody chose.
   *
   * Declaring the variable costs nothing: a custom property does not fetch a
   * font. Noto is only downloaded when a glyph actually needs it, which on
   * en/fr never happens.
   */
  const fontClass = `${quicksand.variable} ${comfortaa.variable} ${notoSansArabic.variable} ${caveat.variable} ${arefRuqaa.variable}`;

  // The stacks every text style reads (font-sans, font-heading,
  // font-annotation), ordered for this page's direction (lib/font-stacks.ts).
  const fontStacks = buildFontStacks(
    {
      quicksand: quicksand.style.fontFamily,
      comfortaa: comfortaa.style.fontFamily,
      notoArabic: notoSansArabic.style.fontFamily,
      caveat: caveat.style.fontFamily,
      arefRuqaa: arefRuqaa.style.fontFamily,
    },
    currentLocaleConfig.direction,
  );

  return (
    <html
      lang={locale}
      dir={currentLocaleConfig.direction}
      className={fontClass}
      style={fontStacks}
      suppressHydrationWarning
      data-scroll-behavior='smooth'
    >
      <head>
        {/*
          Applies the persisted theme class before first paint. A useEffect in
          ThemeProvider runs after paint, so a dark-mode user would see a white
          flash on every navigation. Reading the cookie server-side here would
          force this statically-generated layout to render dynamically for every
          route, so the class is set by this inline snippet instead.
          See lib/theme-script.ts and DESIGN.md 19-E16.
        */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        {/* next/font/google self-hosts all fonts at build time — no runtime
            fetch to fonts.googleapis.com or fonts.gstatic.com is needed.
            Preconnect hints to those origins were removed to avoid opening
            unnecessary TCP connections. */}
        {/* No DNS prefetch for Google Analytics: nothing contacts Google, not
            even a lookup, until the visitor accepts (lib/analytics-consent.ts). */}
      </head>
      {/*
        `font-sans` is the single source of truth for the base face. An inline
        style used to repeat the same stack here and silently win over the
        class, so the file gave two answers to one question. The Arabic-first
        ordering for RTL now lives in globals.css.
      */}
      {/*
        Deliberately physical, and deliberately branched on direction.
        `text-align: start` is NOT equivalent here: it does not place an
        inline-level box (Radix's inline-flex TabsList, for one) on the same
        edge that `text-align: right` does under dir=rtl. Swapping to a logical
        value moved every inline-flex child to the wrong side in Arabic, which
        the RTL screenshot baselines caught. Left as-is; see DESIGN.md 19-E20.
      */}
      <body className={`font-sans antialiased ${isRTL ? 'text-right' : 'text-left'}`}>
        {/* Google Analytics 4 */}
        {process.env['NEXT_PUBLIC_GA_MEASUREMENT_ID'] && (
          <GoogleAnalytics
            measurementId={process.env['NEXT_PUBLIC_GA_MEASUREMENT_ID']}
            enabled={process.env['NEXT_PUBLIC_ENABLE_ANALYTICS'] === 'true'}
          />
        )}

        <NextIntlClientProvider messages={rootMessages}>
          <ChunkErrorBoundary>
            <AppProviders dir={currentLocaleConfig.direction}>{children}</AppProviders>
          </ChunkErrorBoundary>
        </NextIntlClientProvider>
        <CookieConsentWrapper />
        <SpeedInsights />
        <Analytics />
      </body>
    </html>
  );
}
