'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BedDouble, Bike, Dumbbell, Gift, Smartphone, Ticket } from 'lucide-react';
import Image from 'next/image';
import { SUPPORT_EMAIL } from '@foodwaste/shared';

import { HandNote } from '@/components/handdrawn';
import { useScrollReveal } from '@/hooks/useScrollReveal';

import styles from './Section5.module.css';

interface FAQ {
  id: number;
  question: string;
  answer: string;
}

export default function Section5() {
  const t = useTranslations('section5');
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const sectionRef = useScrollReveal<HTMLElement>();

  // FAQ data - using translation keys
  const faqs: FAQ[] = [
    { id: 1, question: t('faqs.faq1.question'), answer: t('faqs.faq1.answer') },
    { id: 2, question: t('faqs.faq2.question'), answer: t('faqs.faq2.answer') },
    { id: 3, question: t('faqs.faq3.question'), answer: t('faqs.faq3.answer') },
    { id: 4, question: t('faqs.faq4.question'), answer: t('faqs.faq4.answer') },
  ];

  const toggleFAQ = (index: number) => {
    setOpenIndex(openIndex === index ? null : index);
  };

  /*
   * A closed answer is `hidden="until-found"`: out of view and out of the
   * accessibility tree, but find-in-page still searches it, and the browser
   * fires `beforematch` on it before showing a match, which opens it here.
   * React 19.2 writes `hidden` as a boolean (`hidden=""`, also on the
   * server, which keeps the answers closed before hydration), so the value is
   * set on the element after each render, and the event, which has no React
   * prop, is listened to directly. A browser without until-found treats any
   * `hidden` as plain hidden, which is where it was before.
   */
  const panels = useRef<(HTMLDivElement | null)[]>([]);
  useLayoutEffect(() => {
    panels.current.forEach((panel, index) => {
      if (panel && index !== openIndex) panel.setAttribute('hidden', 'until-found');
    });
  }, [openIndex]);
  useEffect(() => {
    const listeners = panels.current.map((panel, index) => {
      const open = () => setOpenIndex(index);
      panel?.addEventListener('beforematch', open);
      return () => panel?.removeEventListener('beforematch', open);
    });
    return () => listeners.forEach(remove => remove());
  }, []);

  return (
    <section
      ref={sectionRef}
      id='faq'
      className={`${styles.faq} bg-brand-cream flex justify-center items-center py-3xl md:py-4xl px-lg relative overflow-x-clip`}
      aria-labelledby='faq-heading'
    >
      <div className='max-w-6xl mx-auto w-full'>
        {/* Main Title */}
        <div className='flex flex-col md:flex-row items-start justify-center '>
          {/* Left Side: Image */}
          <div className='sr-left w-full md:w-5/12 flex-shrink-0'>
            <div className='w-full md:w-7/12 flex-shrink-0'>
              {' '}
              {/* Increased from 5/12 to 7/12 */}
              <Image
                src='/images/buy-screen-onoarding/home-screen.webp'
                alt={t('imageAlt')}
                width={520}
                height={530}
                className='w-full max-w-xl mx-auto h-auto object-contain'
                loading='lazy'
              />
            </div>
          </div>

          {/* Right Side: FAQ Content */}
          <div className='w-full md:w-7/12'>
            {/* Section Label */}
            <p
              className='sr-right text-primary-500 text-sm font-semibold uppercase tracking-wide mb-sm'
              style={{ '--sr-delay': '0.2s' } as React.CSSProperties}
            >
              {t('sectionLabel')}
            </p>

            {/* Heading */}
            <h2
              id='faq-heading'
              className='sr-right text-slate-900 text-2xl md:text-3xl font-bold mb-md'
              style={{ '--sr-delay': '0.4s' } as React.CSSProperties}
            >
              {t('title')}
            </h2>

            {/* Description */}
            <p
              className='sr-right text-slate-600 text-base md:text-md leading-relaxed mb-2xl'
              style={{ '--sr-delay': '0.6s' } as React.CSSProperties}
            >
              {t('description')}
            </p>

            {/* FAQ Accordion */}
            <div className='space-y-0'>
              {faqs.map((faq, index) => {
                const isExpanded = openIndex === index;

                return (
                  /*
                    sr-up on the row, never on the answer panel: the panel
                    fades itself in when it opens, and a second opacity
                    animation on the same element would fight it.
                  */
                  <div
                    key={faq.id}
                    className='sr-up border-b border-slate-300'
                    style={{ '--sr-delay': `${0.7 + index * 0.15}s` } as React.CSSProperties}
                  >
                    <h3>
                      <button
                        type='button'
                        className='flex items-center justify-between gap-lg w-full py-lg text-start cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
                        onClick={() => toggleFAQ(index)}
                        aria-expanded={isExpanded ? 'true' : 'false'}
                        aria-controls={`faq-answer-${faq.id}`}
                        id={`faq-trigger-${faq.id}`}
                      >
                        <span className='text-slate-900 text-base md:text-lg font-semibold'>
                          {faq.question}
                        </span>

                        <svg
                          width='18'
                          height='18'
                          viewBox='0 0 18 18'
                          fill='none'
                          xmlns='http://www.w3.org/2000/svg'
                          className={`flex-shrink-0 transition-transform duration-150 ease-in-out text-primary-500 ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                          aria-hidden='true'
                        >
                          <path
                            d='m4.5 7.2 3.793 3.793a1 1 0 0 0 1.414 0L13.5 7.2'
                            stroke='currentColor'
                            strokeWidth='1.5'
                            strokeLinecap='round'
                            strokeLinejoin='round'
                          />
                        </svg>
                      </button>
                    </h3>

                    {/*
                      Answer panel - sibling of button, not nested inside it.
                      Closed, it is `hidden="until-found"` (see above): out of
                      the accessibility tree, so a screen reader no longer reads
                      every answer, but still in the DOM for the FAQPage schema
                      that describes it and for find-in-page. Opening it fades
                      it in (`animate-fade`: opacity only, 350ms, the `slow`
                      reveal token); nothing animates its height, so no cap can
                      clip a long answer (DESIGN.md §8.3 rule 1). Its padding is
                      on the child: until-found keeps the panel's own box, so
                      padding there would show under every closed question.
                    */}
                    <div
                      ref={element => {
                        panels.current[index] = element;
                      }}
                      id={`faq-answer-${faq.id}`}
                      role='region'
                      aria-labelledby={`faq-trigger-${faq.id}`}
                      hidden={!isExpanded}
                      className='animate-fade'
                    >
                      <div className='pb-md'>
                        {faq.id === 4 ? (
                          <div className='text-slate-700 text-sm md:text-base leading-relaxed space-y-md'>
                            {/* Sits above the list rather than inside the answer:
                              the answer is split on newlines and paired with
                              icons by position, so a sentence added to it would
                              take an icon and shift every prize after it. */}
                            <p className='mb-lg'>{t('faqs.faq4.intro')}</p>
                            {(() => {
                              const items = faq.answer.split('\n').filter(item => item.trim());
                              // One icon per prize, in the order the answer
                              // lists them. Falling back to Gift means a prize
                              // added to the copy without an icon still renders.
                              const icons = [BedDouble, Bike, Dumbbell, Smartphone, Ticket];
                              return items.map((item, idx) => {
                                const Icon = icons[idx] ?? Gift;
                                return (
                                  <div key={idx} className='flex items-center gap-md'>
                                    <Icon
                                      className='text-primary-500 mt-xxs h-5 w-5 flex-shrink-0'
                                      strokeWidth={1.75}
                                      aria-hidden='true'
                                    />
                                    <span className='flex-1'>{item}</span>
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        ) : (
                          <p
                            className={`${styles.answer} text-slate-700 text-sm md:text-base leading-relaxed whitespace-pre-line`}
                          >
                            {faq.answer}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/*
              The note sits above the button in normal flow, not pinned beside
              it: the French label is long enough to fill the column at md, and
              in flow it can never overflow or cover anything (§13.13
              Responsive). Static - this sits at the foot of a tall section,
              well below where the section's reveal fires.

              The address used to read toofreshtoowaste.com, a domain that does
              not exist (NXDOMAIN, 2026-10-14), so every message bounced.
            */}
            <div className='mt-2xl flex flex-col items-center gap-xs md:items-start'>
              <HandNote label={t('ctaNote')} tone='green' arrow='down' className='md:ms-lg' />
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=Support Inquiry - Too Fresh To Waste`}
                className='inline-block text-center md:text-start px-2xl py-md bg-primary-500 text-white rounded-full font-bold text-sm md:text-base transition-all duration-300 hover:bg-primary-600 hover:scale-105 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
                aria-label={t('ctaButton')}
              >
                {t('ctaButton')}
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
