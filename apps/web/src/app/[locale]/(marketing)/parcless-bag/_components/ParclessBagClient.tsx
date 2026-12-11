'use client';

import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle } from 'lucide-react';

import { MARK_DURATION, marks } from '@/components/handdrawn';
import { MarqueeTicker } from '@/components/sections/MarqueeTicker';
import { useEnterpriseInquiryForm } from '@/components/sections/use-enterprise-inquiry-form';
import { FailureReference } from '@/components/failure-reference';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';

// ── Constants ────────────────────────────────────────────────
// --font-heading was never defined, so these headings inherited the body face.
const SERIF: CSSProperties = { fontFamily: 'var(--font-heading-stack)' };

const ZELLIGE_LIGHT =
  "url(\"data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none'%3E%3Cg fill='%23C4A35A' fill-opacity='0.045'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E\")";

const ZELLIGE_DARK =
  "url(\"data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none'%3E%3Cg fill='%23C4A35A' fill-opacity='0.03'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E\")";

// ── Bag SVG ──────────────────────────────────────────────────
function BagSVG() {
  return (
    <div
      className='relative w-[460px] h-[540px]'
      style={{ opacity: 0, animation: 'fadeIn 1.2s ease forwards 0.3s' }}
    >
      <svg
        viewBox='0 0 360 420'
        fill='none'
        xmlns='http://www.w3.org/2000/svg'
        className='w-full h-full'
      >
        <defs>
          <linearGradient
            id='bagGrad'
            x1='30'
            y1='110'
            x2='330'
            y2='400'
            gradientUnits='userSpaceOnUse'
          >
            {/* The fixed ramp, not --primary: this page looks the same in both
                themes (parcless-bag.css). `currentColor` is the stop's own
                text colour, so the stop takes the token's value. */}
            <stop offset='0%' className='text-primary-500' stopColor='currentColor' />
            <stop offset='100%' className='text-primary-600' stopColor='currentColor' />
          </linearGradient>
          <linearGradient id='bagShine' x1='0' y1='0' x2='1' y2='1'>
            <stop offset='0%' stopColor='rgba(255,255,255,0.06)' />
            <stop offset='100%' stopColor='rgba(255,255,255,0)' />
          </linearGradient>
        </defs>

        {/* Drop shadow under bag */}
        <ellipse cx='180' cy='408' rx='130' ry='10' fill='rgba(0,0,0,0.28)' />

        {/* Bag body */}
        <rect x='30' y='110' width='300' height='280' rx='18' fill='url(#bagGrad)' />
        <rect x='30' y='110' width='300' height='280' rx='18' fill='url(#bagShine)' />

        {/* Front panel */}
        <rect
          x='52'
          y='148'
          width='256'
          height='220'
          rx='12'
          fill='rgba(255,255,255,0.03)'
          stroke='rgba(196,163,90,0.18)'
          strokeWidth='1'
        />

        {/* Zellige accent pattern */}
        <g opacity='0.12' style={{ stroke: 'hsl(var(--pb-gold))' }} strokeWidth='0.8'>
          <path d='M90 168 L110 190 L90 212 L70 190 Z' />
          <path d='M130 168 L150 190 L130 212 L110 190 Z' />
          <path d='M170 168 L190 190 L170 212 L150 190 Z' />
          <path d='M210 168 L230 190 L210 212 L190 190 Z' />
          <path d='M250 168 L270 190 L250 212 L230 190 Z' />
          <path d='M110 212 L130 234 L110 256 L90 234 Z' />
          <path d='M150 212 L170 234 L150 256 L130 234 Z' />
          <path d='M190 212 L210 234 L190 256 L170 234 Z' />
          <path d='M230 212 L250 234 L230 256 L210 234 Z' />
        </g>

        {/* Leaf logo mark */}
        <path
          d='M175 268 Q180 245 185 268 Q190 282 180 288 Q170 282 175 268Z'
          fill='hsl(var(--pb-forest))'
          opacity='0.9'
        />
        <line
          x1='180'
          y1='268'
          x2='180'
          y2='288'
          style={{ stroke: 'hsl(var(--pb-gold))' }}
          strokeWidth='0.9'
          opacity='0.55'
        />

        {/* Label */}
        <text
          x='180'
          y='342'
          fontFamily='serif'
          fontSize='16'
          fontWeight='400'
          style={{ fill: 'hsl(var(--pb-gold))' }}
          textAnchor='middle'
          opacity='0.92'
          letterSpacing='2'
        >
          PARCLESS BAG
        </text>

        {/* Handles */}
        <path
          d='M110 110 C110 54 148 42 180 42 C212 42 250 54 250 110'
          style={{ stroke: 'hsl(var(--pb-gold))' }}
          strokeWidth='7'
          fill='none'
          strokeLinecap='round'
        />
        <path
          d='M110 110 C110 54 148 42 180 42 C212 42 250 54 250 110'
          stroke='hsl(var(--pb-ground))'
          strokeWidth='3.5'
          fill='none'
          strokeLinecap='round'
        />

        {/* Gusset fold lines */}
        <path d='M30 120 L52 142' stroke='rgba(255,255,255,0.08)' strokeWidth='1' />
        <path d='M330 120 L308 142' stroke='rgba(255,255,255,0.08)' strokeWidth='1' />

        {/* Shine highlight */}
        <ellipse
          cx='88'
          cy='152'
          rx='28'
          ry='7'
          fill='rgba(255,255,255,0.04)'
          transform='rotate(-28 88 152)'
        />
      </svg>
    </div>
  );
}

// ── Hero ─────────────────────────────────────────────────────
function HeroSection() {
  const t = useTranslations('parclessBag.hero');
  const scrollTo = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });

  return (
    <section
      className='h-screen min-h-[680px] bg-[hsl(var(--pb-ground))] grid grid-cols-1 lg:grid-cols-2 relative overflow-hidden'
      style={{ backgroundImage: ZELLIGE_LIGHT }}
    >
      {/* Left - headline */}
      <div className='flex flex-col justify-end px-lg py-5xl sm:px-5xl lg:px-4xl lg:py-6xl relative z-10'>
        <p
          className='text-[hsl(var(--pb-gold-text))] text-[0.68rem] font-semibold tracking-[0.22em] uppercase mb-3xl'
          style={{ opacity: 0, animation: 'fadeUp 0.8s ease forwards 0.2s' }}
        >
          {t('eyebrow')}
        </p>

        <h1
          className='text-[hsl(var(--pb-surface))] mb-3xl'
          style={{
            ...SERIF,
            fontSize: 'clamp(3.4rem, 5.5vw, 5.2rem)',
            lineHeight: 1.06,
            fontWeight: 400,
            opacity: 0,
            animation: 'fadeUp 0.9s ease forwards 0.4s',
          }}
        >
          <span className='block'>{t('headline.line1')}</span>
          <span className='block'>
            {t('headline.line2')}{' '}
            <em className='text-[hsl(var(--pb-gold-text))]'>
              {/* The loop's gold is the global --secondary, which today is the
                  same #C4A25A as this page's --pb-gold, so it matches the pinned
                  palette (§19-E33) by value, not by reference: if --secondary
                  ever moves, this loop moves with it. It waits out the
                  heading's fadeUp (0.4s + 0.9s). */}
              {t.rich('headline.line2Em', {
                circled: marks.circled('gold', {
                  play: 'load',
                  delay: 1300,
                  duration: MARK_DURATION.slowest,
                }),
              })}
            </em>
          </span>
          {t('headline.line3Em') && (
            <span className='block'>
              <em className='text-[hsl(var(--pb-gold-text))]'>{t('headline.line3Em')}</em>
            </span>
          )}
        </h1>

        <p
          className='text-[hsl(var(--pb-sage))] text-[0.98rem] font-light leading-[1.75] max-w-[370px] mb-11'
          style={{ opacity: 0, animation: 'fadeUp 0.9s ease forwards 0.6s' }}
        >
          {t('subtitle')}
        </p>

        <div
          className='flex flex-wrap gap-lg items-center'
          style={{ opacity: 0, animation: 'fadeUp 0.9s ease forwards 0.8s' }}
        >
          <a
            href='#cta'
            className='bg-[hsl(var(--pb-gold))] text-[hsl(var(--pb-ink))] font-semibold text-[0.82rem] tracking-[0.09em] uppercase px-2xl sm:px-5xl py-lg rounded-full flex items-center gap-sm transition-all hover:-translate-y-xxs hover:bg-[hsl(var(--pb-surface))] hover:shadow-[0_14px_42px_rgba(196,163,90,0.38)]'
          >
            {t('ctaPartner')}
            <svg
              width='15'
              height='15'
              viewBox='0 0 24 24'
              fill='none'
              stroke='currentColor'
              strokeWidth='2.5'
              className='rtl:rotate-180'
              aria-hidden='true'
            >
              <path d='M5 12h14M12 5l7 7-7 7' />
            </svg>
          </a>
          <button
            className='text-[hsl(var(--pb-surface)/0.65)] text-[0.84rem] underline underline-offset-4 bg-transparent border-0 px-sm py-lg cursor-pointer transition-colors hover:text-[hsl(var(--pb-gold-text))]'
            onClick={() => scrollTo('concept')}
          >
            {t('ctaLearnMore')}
          </button>
        </div>
      </div>

      {/* Right - bag (hidden on mobile) */}
      <div className='hidden lg:flex items-center justify-center relative z-10'>
        <BagSVG />
      </div>
    </section>
  );
}

// ── Marquee ──────────────────────────────────────────────────
/*
 * The shared ticker in this page's gold (§19-E33), so it stops under reduced
 * motion, loops the right way in Arabic and reads its lines once, like the
 * other four.
 */
function MarqueeStrip() {
  const t = useTranslations('parclessBag.marquee');
  const items = t.raw('items') as string[];

  return <MarqueeTicker lines={items} tone='parcless' />;
}

// ── Concept ──────────────────────────────────────────────────
function ConceptSection() {
  const t = useTranslations('parclessBag.concept');
  const miniStats = t.raw('miniStats') as Array<{ n: string; l: string }>;
  const tags = t.raw('tags') as string[];

  return (
    <section
      id='concept'
      className='bg-[hsl(var(--pb-surface))] px-lg sm:px-5xl py-5xl lg:px-5xl lg:py-28 grid grid-cols-1 lg:grid-cols-2 gap-[72px] items-center'
    >
      {/* Left */}
      <div>
        <p className='sr-up text-[hsl(var(--pb-terracotta))] text-[0.63rem] font-semibold tracking-[0.26em] uppercase mb-[18px]'>
          {t('label')}
        </p>
        <h2
          className='sr-up sr-d1 text-[hsl(var(--pb-ink))] mb-2xl'
          style={{
            ...SERIF,
            fontSize: 'clamp(2.4rem, 3.8vw, 3.6rem)',
            fontWeight: 400,
            lineHeight: 1.1,
          }}
        >
          {t('headlineBefore')} <em className='text-[hsl(var(--pb-forest))]'>{t('headlineEm')}</em>
          <br />
          {t('headlineAfter')}
        </h2>
        <p className='sr-up sr-d2 text-[hsl(var(--pb-slate))] text-[0.96rem] font-light leading-[1.82] mb-xl'>
          {t('body1')}
        </p>
        <p className='sr-up sr-d2 text-[hsl(var(--pb-slate))] text-[0.96rem] font-light leading-[1.82]'>
          {t('body2')}
        </p>
        <div className='sr-up sr-d3 flex flex-wrap gap-[10px] mt-3xl'>
          {tags.map((tag, i) => (
            <span
              key={tag}
              className={`text-[0.68rem] font-medium tracking-[0.1em] uppercase px-[18px] py-sm rounded-full ${
                i === 0
                  ? 'bg-[hsl(var(--pb-ground))] text-[hsl(var(--pb-surface))]'
                  : 'text-[hsl(var(--pb-ink))] border border-[hsl(var(--pb-ground)/0.35)]'
              }`}
            >
              {tag}
            </span>
          ))}
        </div>
      </div>

      {/* Right - stat card */}
      <div className='sr-up sr-d2 relative'>
        <span className='absolute -top-[18px] right-4xl z-10 bg-[hsl(var(--pb-terracotta))] text-white rounded-full px-[22px] py-[10px] text-[0.72rem] font-semibold tracking-[0.08em] uppercase shadow-[0_8px_28px_rgba(171,79,59,0.45)] animate-float-tilt motion-reduce:animate-none'>
          {t('badge')}
        </span>
        <div className='bg-[hsl(var(--pb-ground))] rounded-[22px] p-11 relative overflow-hidden'>
          <p className='text-[hsl(var(--pb-gold-text))] text-[0.62rem] tracking-[0.2em] uppercase mb-[18px]'>
            {t('statLabel')}
          </p>
          <p
            className='text-[hsl(var(--pb-surface))] leading-none mb-[6px]'
            style={{ ...SERIF, fontSize: '5.5rem', fontWeight: 300 }}
          >
            {/* A sourced figure (statDesc names the source), not a partner stat: there is none yet. */}
            <span className='text-[hsl(var(--pb-gold-text))]'>{t('statValue')}</span>
            {t('statUnit')}
          </p>
          <p className='text-[hsl(var(--pb-sage))] text-[0.87rem] font-light leading-[1.65] mb-5xl'>
            {t('statDesc')}
          </p>
          <div className='grid grid-cols-2 gap-lg'>
            {miniStats.map(({ n, l }) => (
              <div key={n} className='bg-[rgba(255,255,255,0.055)] rounded-xl p-[18px]'>
                <p
                  className='text-[hsl(var(--pb-gold-text))] text-[1.75rem] font-light'
                  style={SERIF}
                >
                  {n}
                </p>
                <p className='text-[hsl(var(--pb-sage))] text-[0.68rem] font-light mt-xs'>{l}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ── How It Works ─────────────────────────────────────────────
function HowItWorksSection() {
  const t = useTranslations('parclessBag.howItWorks');
  const steps = t.raw('steps') as Array<{ n: string; icon: string; title: string; body: string }>;

  return (
    <section
      className='bg-[hsl(var(--pb-ground))] px-lg sm:px-5xl py-5xl lg:px-5xl lg:py-28 relative overflow-hidden'
      style={{ backgroundImage: ZELLIGE_DARK }}
    >
      <div className='text-center mb-[72px] sr-up'>
        <p className='text-[hsl(var(--pb-gold-text))] text-[0.63rem] font-semibold tracking-[0.26em] uppercase mb-[14px]'>
          {t('label')}
        </p>
        <h2
          className='text-[hsl(var(--pb-surface))] mb-[14px]'
          style={{ ...SERIF, fontSize: 'clamp(2.4rem, 3.8vw, 3.6rem)', fontWeight: 400 }}
        >
          {t('headlineBefore')}{' '}
          <em className='text-[hsl(var(--pb-gold-text))]'>{t('headlineEm')}</em>
        </h2>
        <p className='text-[hsl(var(--pb-sage))] text-[0.96rem] font-light max-w-[460px] mx-auto leading-[1.72]'>
          {t('subtitle')}
        </p>
      </div>

      <div className='grid grid-cols-1 lg:grid-cols-3 gap-lg'>
        {steps.map(({ n, icon, title, body }, i) => (
          <div
            key={n}
            className={`sr-up sr-d${i + 1} bg-[rgba(255,255,255,0.04)] border border-[rgba(196,163,90,0.14)] rounded-[20px] p-11 transition-all duration-300 hover:bg-[rgba(196,163,90,0.08)] hover:border-[rgba(196,163,90,0.38)] hover:-translate-y-sm`}
          >
            {/*
              Watermark. At 18% gold on the card it measures 1.29, and even at
              full opacity it only reaches 2.34 - it cannot meet 3:1 as text.
              It is decoration: the step is already carried by document order
              and by the step title, so it is hidden from assistive tech rather
              than left in the tree failing.
            */}
            <p
              aria-hidden='true'
              className='text-[hsl(var(--pb-gold)/0.18)] leading-none mb-xl'
              style={{ ...SERIF, fontSize: '4.5rem', fontWeight: 300 }}
            >
              {n}
            </p>
            {/*
              Decorative pictogram; the step title carries the meaning. It set
              no colour of its own, so it inherited `--foreground` from <body> -
              the one thing on this page still tied to the app theme, which put
              near-white on the gold chip at 2.32 in dark mode. Pinned to the
              page ink (7.23) and taken out of the accessibility tree.
            */}
            <div
              aria-hidden='true'
              className='w-[46px] h-[46px] bg-[hsl(var(--pb-gold))] text-[hsl(var(--pb-ink))] rounded-[11px] flex items-center justify-center mb-[22px] text-[1.3rem]'
            >
              {icon}
            </div>
            <h3
              className='text-[hsl(var(--pb-surface))] mb-[14px]'
              style={{ ...SERIF, fontSize: '1.5rem', fontWeight: 400 }}
            >
              {title}
            </h3>
            <p className='text-[hsl(var(--pb-sage))] text-[0.88rem] font-light leading-[1.72]'>
              {body}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

// ── Benefits ─────────────────────────────────────────────────
type BenefitType = 'dark' | 'green' | 'gold' | 'light' | 'terra';

const BENEFIT_STYLES: Record<BenefitType, { bg: string; title: string; body: string }> = {
  dark: {
    bg: 'bg-[hsl(var(--pb-ground))]',
    title: 'text-[hsl(var(--pb-gold-text))]',
    body: 'text-[hsl(var(--pb-sage))]',
  },
  green: {
    bg: 'bg-[hsl(var(--pb-forest))]',
    title: 'text-[hsl(var(--pb-surface))]',
    body: 'text-[hsl(var(--pb-surface))]',
  },
  gold: {
    bg: 'bg-[hsl(var(--pb-gold))]',
    title: 'text-[hsl(var(--pb-ink))]',
    body: 'text-[hsl(var(--pb-ink))]',
  },
  light: {
    bg: 'bg-[hsl(var(--pb-surface-2))] border border-primary-500/10',
    title: 'text-[hsl(var(--pb-ink))]',
    body: 'text-[hsl(var(--pb-ink))]',
  },
  terra: { bg: 'bg-[hsl(var(--pb-terracotta))]', title: 'text-white', body: 'text-white' },
};

const BENEFIT_LAYOUT: Array<{ type: BenefitType; wide?: boolean; icon: string }> = [
  { type: 'dark', wide: true, icon: '💰' },
  { type: 'green', icon: '🌿' },
  { type: 'light', icon: '📊' },
  { type: 'gold', icon: '🤝' },
  { type: 'terra', icon: '🏛️' },
  { type: 'dark', icon: '🎯' },
];

function BenefitsSection() {
  const t = useTranslations('parclessBag.benefits');
  const benefitTexts = t.raw('items') as Array<{ title: string; body: string }>;

  return (
    <section className='bg-[hsl(var(--pb-surface))] px-lg sm:px-5xl py-5xl lg:px-5xl lg:py-28'>
      <div className='mb-[52px] sr-up'>
        <p className='text-[hsl(var(--pb-terracotta))] text-[0.63rem] font-semibold tracking-[0.26em] uppercase mb-[10px]'>
          {t('label')}
        </p>
        <h2
          className='text-[hsl(var(--pb-ink))] mb-[10px]'
          style={{ ...SERIF, fontSize: 'clamp(2.4rem, 3.8vw, 3.6rem)', fontWeight: 400 }}
        >
          {t('headlineBefore')} <em className='text-[hsl(var(--pb-forest))]'>{t('headlineEm')}</em>
          <br />
          {t('headlineAfter')}
        </h2>
        <p className='text-[hsl(var(--pb-slate-muted))] text-[0.96rem] font-light'>
          {t('subtitle')}
        </p>
      </div>

      <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-[18px]'>
        {BENEFIT_LAYOUT.map((layout, i) => {
          const text = benefitTexts[i];
          const s = BENEFIT_STYLES[layout.type];
          return (
            <div
              key={i}
              className={`sr-up sr-d${(i % 3) + 1} ${s.bg} ${layout.wide ? 'lg:col-span-2' : ''} rounded-[20px] p-[38px] transition-transform duration-300 hover:-translate-y-1.5`}
            >
              {/*
                Decorative pictogram - the card title says the same thing. It is
                also emoji, which paint as colour glyphs and ignore `color`
                entirely, so a contrast ratio computed from the inherited ink is
                meaningless. It inherited `--pb-ink` and measured 1.84 on the
                two dark cards. Hidden from assistive tech, and given the card's
                own body colour so it stays legible if a platform renders the
                glyph monochrome.
              */}
              <span aria-hidden='true' className={`block text-[1.9rem] mb-[22px] ${s.body}`}>
                {layout.icon}
              </span>
              <h3
                className={`${s.title} mb-[10px]`}
                style={{ ...SERIF, fontSize: '1.45rem', fontWeight: 400, lineHeight: 1.2 }}
              >
                {text.title}
              </h3>
              {/*
                No opacity here. It used to carry `opacity-[0.82]`, which blends
                the label toward its own card and cost every variant roughly 0.8
                of contrast - it is why the sage body measured 3.23 rather than
                4.02, and the terracotta body 3.37 rather than 4.22. The five
                body colours are already muted by choice; the alpha was doing
                the same job twice.
              */}
              <p className={`${s.body} text-[0.84rem] font-light leading-[1.72]`}>{text.body}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── Quote ────────────────────────────────────────────────────
function QuoteSection() {
  const t = useTranslations('parclessBag.quote');

  return (
    <section className='bg-[hsl(var(--pb-surface))] px-lg sm:px-5xl py-6xl lg:px-5xl flex flex-col items-center text-center'>
      {/*
        Typographic ornament, not content - the quotation is a real
        <blockquote> below and measures 14.74. Gold on cream tops out at 2.04
        even opaque, so this is hidden rather than counted as text.
      */}
      <div
        aria-hidden='true'
        className='sr-up text-[hsl(var(--pb-gold))] leading-[0.4] mb-4xl'
        style={{ ...SERIF, fontSize: '7rem', opacity: 0.38 }}
      >
        &ldquo;
      </div>
      <blockquote
        className='sr-up text-[hsl(var(--pb-ink))] max-w-[680px] mb-3xl'
        style={{
          ...SERIF,
          fontSize: 'clamp(1.5rem, 2.8vw, 2.2rem)',
          fontWeight: 300,
          fontStyle: 'italic',
          lineHeight: 1.42,
        }}
      >
        {t('text')}
      </blockquote>
      <cite className='sr-up text-[hsl(var(--pb-terracotta))] text-[0.74rem] font-semibold tracking-[0.16em] uppercase not-italic'>
        {t('cite')}
      </cite>
    </section>
  );
}

// ── CTA ──────────────────────────────────────────────────────
/**
 * Tags the inquiry for the admin who reads it, so a Parcless sign-up is told
 * apart from a /companies one. Not shown to the visitor, so not translated.
 */
const PARCLESS_INQUIRY_TAG = 'Parcless Bag programme';

const CTA_FIELDS = [
  { name: 'companyName', type: 'text', autoComplete: 'organization' },
  { name: 'email', type: 'email', autoComplete: 'email' },
  { name: 'firstName', type: 'text', autoComplete: 'given-name' },
  { name: 'lastName', type: 'text', autoComplete: 'family-name' },
  { name: 'phone', type: 'tel', autoComplete: 'tel' },
] as const;

const CTA_FIELD_NAMES = CTA_FIELDS.map(field => field.name);
const CTA_FIXED = { message: PARCLESS_INQUIRY_TAG } as const;

/*
 * The §11.3 ring in the page's gold (4.38 on its ground, past the 3:1 a focus
 * indicator needs; the global teal ring would vanish on this teal), offset by
 * the ground itself. 16px text on phones so iOS Safari does not zoom (§13.2).
 */
const CTA_RING =
  'outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--pb-gold))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--pb-ground))]';
const CTA_INPUT = `w-full bg-[rgba(255,255,255,0.07)] border border-[rgba(196,163,90,0.28)] rounded-full px-[22px] py-[13px] text-[hsl(var(--pb-surface))] text-md md:text-base transition-colors placeholder:text-[hsl(var(--pb-surface)/0.7)] focus-visible:border-[hsl(var(--pb-gold))] aria-[invalid=true]:border-[hsl(var(--pb-terracotta))] ${CTA_RING}`;

function CTASection() {
  const t = useTranslations('parclessBag.cta');
  // What it checks and how it fails is shared with /companies (§15.1).
  const inquiry = useEnterpriseInquiryForm({ fields: CTA_FIELD_NAMES, fixed: CTA_FIXED });
  const { status } = inquiry;
  const successRef = useRef<HTMLParagraphElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  // The form is replaced by the thank-you, and a refusal is announced: focus
  // follows each, so a keyboard or screen-reader user lands on what changed.
  useEffect(() => {
    if (status === 'success') successRef.current?.focus();
    if (status === 'error') alertRef.current?.focus();
  }, [status]);

  const submitting = status === 'submitting';

  return (
    <section
      id='cta'
      className='bg-[hsl(var(--pb-ground))] px-lg sm:px-5xl py-6xl lg:px-5xl relative overflow-hidden'
    >
      <div className='max-w-[680px] relative z-10'>
        <p className='sr-up text-[hsl(var(--pb-gold-text))] text-[0.62rem] tracking-[0.26em] uppercase mb-[18px]'>
          {t('label')}
        </p>
        <h2
          className='sr-up text-[hsl(var(--pb-surface))] mb-[18px]'
          style={{
            ...SERIF,
            fontSize: 'clamp(2.4rem, 3.8vw, 3.6rem)',
            fontWeight: 400,
            lineHeight: 1.08,
          }}
        >
          {t('headline')}
          <br />
          <em className='text-[hsl(var(--pb-gold-text))]'>{t('headlineEm')}</em>
        </h2>
        <p className='sr-up text-[hsl(var(--pb-sage))] text-[0.96rem] font-light leading-[1.75] mb-5xl'>
          {t('body')}
        </p>

        {/* No scroll reveal on the form: §8.4 keeps it off a control the user is about to use. */}
        {status === 'success' ? (
          <div role='status' className='max-w-[460px]'>
            <p
              ref={successRef}
              tabIndex={-1}
              className='rounded-full bg-[hsl(var(--pb-forest))] px-xl py-lg text-center font-semibold text-white outline-none'
            >
              {t('submitted')}
            </p>
          </div>
        ) : (
          <form className='flex flex-col gap-md max-w-[460px]' onSubmit={inquiry.submit}>
            {CTA_FIELDS.map(field => {
              const error = inquiry.error(field.name);
              return (
                <div key={field.name}>
                  <label
                    htmlFor={inquiry.inputId(field.name)}
                    className='mb-xs block text-sm font-semibold tracking-wide text-[hsl(var(--pb-sage))]'
                  >
                    {t(`fields.${field.name}`)} *
                  </label>
                  <input
                    {...inquiry.control(field.name)}
                    type={field.type}
                    autoComplete={field.autoComplete}
                    required
                    {...(field.name === 'email' ? { placeholder: t('placeholder') } : {})}
                    className={CTA_INPUT}
                  />
                  {/* §15.1: under the field, with an icon, saying what to do.
                      The page's cream on its own ground (§19-E33): the error
                      red would not read on this teal. */}
                  {error && (
                    <p
                      id={inquiry.errorId(field.name)}
                      className='mt-xs flex items-start gap-xs text-sm text-[hsl(var(--pb-surface))]'
                    >
                      <AlertCircle
                        className='mt-xxs size-4 shrink-0 text-[hsl(var(--pb-gold))]'
                        aria-hidden='true'
                      />
                      {error}
                    </p>
                  )}
                </div>
              );
            })}

            {status === 'error' && (
              <div
                ref={alertRef}
                role='alert'
                tabIndex={-1}
                className='rounded-xl border border-[hsl(var(--pb-terracotta))] px-lg py-md text-sm text-[hsl(var(--pb-surface))] outline-none'
              >
                <p>{inquiry.failure?.message ?? t('error')}</p>
                <FailureReference
                  reference={inquiry.failure?.reference ?? null}
                  className='mt-xs text-[hsl(var(--pb-surface))]'
                />
              </div>
            )}

            <button
              type='submit'
              disabled={submitting}
              className={`mt-xs flex min-h-12 w-full items-center justify-center gap-sm sm:w-auto sm:self-start font-semibold text-[0.82rem] tracking-[0.09em] uppercase px-5xl py-lg rounded-full flex-shrink-0 transition-all bg-[hsl(var(--pb-gold))] text-[hsl(var(--pb-ink))] enabled:hover:-translate-y-xxs enabled:hover:bg-[hsl(var(--pb-surface))] disabled:opacity-70 ${CTA_RING}`}
            >
              {t('submit')}
              <svg
                width='14'
                height='14'
                viewBox='0 0 24 24'
                fill='none'
                stroke='currentColor'
                strokeWidth='2.5'
                className='rtl:rotate-180'
                aria-hidden='true'
              >
                <path d='M5 12h14M12 5l7 7-7 7' />
              </svg>
            </button>
            {/* The label stays put while sending (§15.1); this says so out loud. */}
            <span role='status' className='sr-only'>
              {submitting ? t('submitting') : ''}
            </span>
          </form>
        )}
        <UnsavedChangesGuard {...inquiry.unsaved} />

        <p className='sr-up mt-[13px] text-[0.72rem] text-[hsl(var(--pb-surface)/0.65)]'>
          {t('note')}
        </p>
      </div>
    </section>
  );
}

// ── Page composition ─────────────────────────────────────────
export default function ParclessBagClient() {
  return (
    /*
     * `parcless-bag-theme` pins this page's palette so it does not invert with
     * the app theme - see parcless-bag.css. It sits on <main> rather than
     * higher up so the shared <Header /> keeps the real design-system tokens.
     */
    <main role='main' className='parcless-bag-theme'>
      <HeroSection />
      <MarqueeStrip />
      <ConceptSection />
      <HowItWorksSection />
      <BenefitsSection />
      <QuoteSection />
      <CTASection />
    </main>
  );
}
