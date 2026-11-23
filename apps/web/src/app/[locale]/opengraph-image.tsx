import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ImageResponse } from 'next/og';

import { locales } from '@/i18n/config';
import { RtlLine } from '@/lib/og-rtl-line';

/*
 * No `runtime = 'edge'` here any more.
 *
 * Next 16 disables static generation for any page on the edge runtime, so
 * keeping it turned this route from a build-time artifact into an on-demand
 * one - the single page behind the 275 -> 274 drop in generated pages. Next 16
 * also deprecates the edge runtime generally.
 *
 * `ImageResponse` from next/og runs on the Node runtime, so dropping the export
 * restores the Next 15 behaviour rather than changing it. The middleware is a
 * separate case and deliberately stays on edge: it verifies JWTs with `jose`.
 */
export const alt = 'Too Fresh To Waste';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/*
 * One card per locale, drawn at build. Without it the card was drawn on demand
 * on every crawl, so a link shared after a quiet spell had its preview wait on
 * a cold function (2026-11-23).
 */
export function generateStaticParams(): { locale: string }[] {
  return locales.map(locale => ({ locale }));
}

/*
 * The Arabic face, read from disk as the Next 16 docs do on the Node runtime
 * (output file tracing follows `join(process.cwd(), …)` into the deployment).
 * It used to be `fetch(new URL('./….ttf', import.meta.url))`, an edge-runtime
 * idiom: on Node that fetch throws, so every /ar preview failed. It covers the
 * Latin brand name and the digits on the Arabic card too. Read on the first
 * Arabic render, not at import: an eager read that failed would be a rejection
 * nobody awaits on en and fr, which Node turns into a crash.
 */
let notoSansArabicBold: Promise<Buffer> | undefined;
function loadNotoSansArabicBold(): Promise<Buffer> {
  notoSansArabicBold ??= readFile(
    join(process.cwd(), 'assets/fonts/noto-sans-arabic-700.ttf'),
  ).catch((error: unknown) => {
    notoSansArabicBold = undefined; // the next render tries again
    throw error;
  });
  return notoSansArabicBold;
}

interface Props {
  params: Promise<{ locale: string }>;
}

export default async function OGImage({ params }: Props) {
  const { locale } = await params;
  const isRtl = locale === 'ar';

  const titles: Record<string, string> = {
    en: 'Reduce Food Waste. Save Money.',
    fr: 'Réduisez le gaspillage. Économisez.',
    ar: 'قلّل هدر الطعام. وفّر المال.',
  };

  const subtitles: Record<string, string> = {
    en: 'Save up to 90% on surplus food from local restaurants',
    fr: "Économisez jusqu'à 90% sur la nourriture en surplus",
    ar: 'وفّر حتى 90% على الطعام الفائض من المطاعم المحلية',
  };

  const title = titles[locale] ?? titles['en'];
  const subtitle = subtitles[locale] ?? subtitles['en'];

  // `fonts` only for Arabic: next/og falls back to its default face when the
  // option is absent (`options.fonts || defaultFonts`), and an empty array is
  // not absent - passing `[]` left en and fr with no font at all.
  const arabicFonts = isRtl
    ? {
        fonts: [
          {
            name: 'NotoSansArabic',
            data: await loadNotoSansArabicBold(),
            style: 'normal' as const,
            weight: 700 as const,
          },
        ],
      }
    : {};

  const fontFamily = isRtl ? 'NotoSansArabic' : 'sans-serif';
  const direction = isRtl ? 'rtl' : 'ltr';
  const alignItems = isRtl ? 'flex-end' : 'flex-start';

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems,
        justifyContent: 'center',
        background: 'linear-gradient(135deg, #1E4448 0%, #2d6a70 100%)',
        padding: '60px 80px',
        direction,
        fontFamily,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          marginBottom: 32,
          flexDirection: isRtl ? 'row-reverse' : 'row',
        }}
      >
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 12,
            background: '#F55449',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            ...(isRtl ? { marginLeft: 16 } : { marginRight: 16 }),
          }}
        />
        <span style={{ color: '#ffffff', fontSize: 24, fontWeight: 600, fontFamily }}>
          Too Fresh To Waste
        </span>
      </div>
      <div
        style={{
          color: '#ffffff',
          fontSize: 52,
          fontWeight: 700,
          lineHeight: 1.2,
          marginBottom: 20,
          maxWidth: 800,
          fontFamily,
          textAlign: isRtl ? 'right' : 'left',
          // RtlLine is several boxes, which satori lays out only inside flex.
          ...(isRtl ? { display: 'flex' } : {}),
        }}
      >
        {isRtl ? <RtlLine text={title} /> : title}
      </div>
      <div
        style={{
          color: 'rgba(255,255,255,0.8)',
          fontSize: 26,
          maxWidth: 700,
          fontFamily,
          textAlign: isRtl ? 'right' : 'left',
          // RtlLine is several boxes, which satori lays out only inside flex.
          ...(isRtl ? { display: 'flex' } : {}),
        }}
      >
        {isRtl ? <RtlLine text={subtitle} /> : subtitle}
      </div>
    </div>,
    { ...size, ...arabicFonts },
  );
}
