'use client';

import { useTranslations } from 'next-intl';
import { HighlighterMark, MarkerUnderline } from '@/components/handdrawn';
import { StoreButtons } from '@/components/sections/StoreButtons';
import { useScrollReveal } from '@/hooks/useScrollReveal';

/**
 * Section 2: App Introduction
 *
 * Features:
 * - Cream ground (`bg-brand-cream`)
 * - Title with primary green color and rewards icon
 * - Subtitle in the light-ground body ink (`text-primary-500/75`)
 * - App Store and Google Play download buttons
 */
export default function Section2() {
  const t = useTranslations('section2');
  const sectionRef = useScrollReveal<HTMLElement>();

  return (
    <section
      ref={sectionRef}
      id='app'
      className='bg-brand-cream pt-4xl md:pt-3xl lg:pt-4xl pb-lg md:pb-2xl lg:pb-4xl px-lg'
      aria-labelledby='app-heading'
    >
      <div className='container mx-auto max-w-6xl'>
        {/* Title with rewards icon */}
        <h2
          id='app-heading'
          className='sr-up text-primary-500 text-3xl md:text-4xl lg:text-5xl font-bold text-center mb-2xl leading-tight'
        >
          {/*
            One phrase, two marks, in the order a hand would make them: the
            highlighter over what the app takes in, then the underline under
            what you get out (§13.14 Placement). The page's only pink.
          */}
          {t.rich('title', {
            highlighted: chunks => (
              <HighlighterMark play='reveal' delay={800}>
                {chunks}
              </HighlighterMark>
            ),
            underlined: chunks => (
              <MarkerUnderline tone='blue' dot play='reveal' delay={1300}>
                {chunks}
              </MarkerUnderline>
            ),
          })}
          <span
            className='inline-block ms-sm text-4xl md:text-5xl lg:text-6xl'
            role='img'
            aria-label='rewards'
          >
            🎁
          </span>
        </h2>

        {/* Subtitle */}
        <p
          className='sr-up text-primary-500/75 text-base md:text-lg lg:text-xl text-center mb-3xl max-w-4xl mx-auto leading-relaxed'
          style={{ '--sr-delay': '0.4s' } as React.CSSProperties}
        >
          {t.rich('description', {
            discount: chunks => <span className='font-bold text-primary-500'>{chunks}</span>,
          })}
        </p>

        {/* Download Buttons */}
        <StoreButtons className='sr-up' style={{ '--sr-delay': '0.8s' } as React.CSSProperties} />
      </div>
    </section>
  );
}
