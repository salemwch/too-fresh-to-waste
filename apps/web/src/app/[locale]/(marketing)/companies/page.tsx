'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { motion, useInView } from 'framer-motion';
import { MARK_DURATION, marks, MarkerUnderline } from '@/components/handdrawn';
import { Header } from '@/components/layout';
import { EnterpriseForm } from '@/components/sections/EnterpriseForm';
import { formatFigure, parseFigure } from '@/lib/count-up';

// ─── Animated counter ────────────────────────────────────────────────────────
function Counter({ target }: { target: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const figure = parseFigure(target);
  const [display, setDisplay] = useState(() => (figure ? formatFigure(figure, 0) : target));

  useEffect(() => {
    if (!inView) return;
    const parsed = parseFigure(target);
    // Nothing to count ("∞", a word): the initial state already shows it as written.
    if (!parsed) return;
    let current = 0;
    const duration = 1800;
    const step = 16;
    const increment = parsed.value / (duration / step);
    const timer = setInterval(() => {
      current += increment;
      if (current >= parsed.value) {
        // Land on the authored text exactly, its decimal mark included.
        setDisplay(target);
        clearInterval(timer);
      } else {
        setDisplay(formatFigure(parsed, current));
      }
    }, step);
    return () => clearInterval(timer);
  }, [inView, target]);

  return <span ref={ref}>{display}</span>;
}

// ─── Framework card ───────────────────────────────────────────────────────────
interface FrameworkItem {
  code: string;
  title: string;
  body: string;
}

function FrameworkCard({ item, index }: { item: FrameworkItem; index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 32 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.5, delay: index * 0.07, ease: 'easeOut' }}
      className='group relative rounded-2xl p-2xl cursor-default overflow-hidden bg-white border border-brand-teal/[.12]'
      whileHover={{
        boxShadow: '0 8px 32px rgba(0,82,80,0.10)',
        borderColor: 'rgba(0,82,80,0.35)',
      }}
    >
      {/* Top accent line */}
      <div className='absolute top-0 left-0 w-full h-0.5 bg-gradient-teal-r' aria-hidden='true' />

      {/* Code badge */}
      <span className='inline-block text-[10px] font-black tracking-[0.2em] uppercase px-2.5 py-xs rounded-full mb-lg bg-brand-green/[.08] text-brand-green'>
        {item.code}
      </span>

      <h3 className='font-bold text-base mb-sm text-brand-teal font-heading'>{item.title}</h3>
      <p className='text-sm leading-relaxed text-brand-dark/60'>{item.body}</p>
    </motion.div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function CompaniesPage() {
  const t = useTranslations('companies');

  const stats = t.raw('hero.stats') as Array<{
    value: string;
    label: string;
    source: string;
  }>;
  const frameworks = t.raw('frameworks.items') as FrameworkItem[];
  const employeePoints = t.raw('employee.points') as Array<{ title: string; body: string }>;
  const trustPoints = t.raw('form.trust') as string[];

  const employeeIcons = [
    // piggy bank
    <svg key='0' className='w-6 h-6' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
      <path
        strokeLinecap='round'
        strokeLinejoin='round'
        strokeWidth={1.5}
        d='M12 8c-2.21 0-4 1.343-4 3s1.79 3 4 3 4-1.343 4-3-1.79-3-4-3zM4 12c0 4.418 3.582 8 8 8s8-3.582 8-8'
      />
      <path
        strokeLinecap='round'
        strokeLinejoin='round'
        strokeWidth={1.5}
        d='M20 10h1a1 1 0 010 2h-1'
      />
    </svg>,
    // smile
    <svg key='1' className='w-6 h-6' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
      <circle cx='12' cy='12' r='10' strokeWidth={1.5} />
      <path strokeLinecap='round' strokeWidth={1.5} d='M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01' />
    </svg>,
    // chart rising
    <svg key='2' className='w-6 h-6' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
      <path
        strokeLinecap='round'
        strokeLinejoin='round'
        strokeWidth={1.5}
        d='M13 7h8m0 0v8m0-8l-8 8-4-4-6 6'
      />
    </svg>,
    // check shield
    <svg key='3' className='w-6 h-6' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
      <path
        strokeLinecap='round'
        strokeLinejoin='round'
        strokeWidth={1.5}
        d='M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z'
      />
    </svg>,
  ];

  return (
    <div className={'min-h-screen bg-cream text-brand-dark font-sans'}>
      <Header />

      {/* ── HERO ──────────────────────────────────────────────────── */}
      <section className='relative min-h-[calc(100vh-72px)] flex items-center pt-5xl pb-6xl overflow-hidden bg-companies-hero'>
        {/* Decorative circles */}
        <div
          className='absolute -top-6xl -right-6xl w-[480px] h-[480px] rounded-full opacity-[.07] pointer-events-none bg-brand-teal'
          aria-hidden='true'
        />
        <div
          className='absolute bottom-0 -left-6xl w-72 h-72 rounded-full opacity-[.05] pointer-events-none bg-brand-teal'
          aria-hidden='true'
        />

        <div className='max-w-7xl mx-auto px-2xl lg:px-6xl w-full grid lg:grid-cols-[1fr_420px] xl:grid-cols-[1fr_480px] gap-3xl lg:gap-4xl items-start'>
          {/* Left: Hook */}
          <div>
            <motion.p
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.5 }}
              className='text-xs font-black tracking-[0.25em] uppercase mb-2xl text-brand-green'
            >
              {t('hero.eyebrow')}
            </motion.p>

            <motion.h1
              initial={{ opacity: 0, y: 32 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 0.1 }}
              className='text-5xl md:text-6xl xl:text-7xl font-black leading-[1.05] tracking-tight mb-4xl font-heading text-brand-dark'
            >
              {/* Approximately after the headline's 0.1s + 0.7s fade-in. The loop
                  is CSS and counts from first paint; the fade is framer-motion
                  and counts from hydration. On a slow hydration the loop is
                  already drawn when the heading fades in, which is the right
                  end state, just without the draw. */}
              {t.rich('hero.headline', {
                circled: marks.circled('green', {
                  play: 'load',
                  delay: 900,
                  duration: MARK_DURATION.slowest,
                }),
              })}
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.25 }}
              className='text-lg leading-relaxed max-w-xl mb-3xl text-brand-dark/65'
            >
              {t('hero.sub')}
            </motion.p>

            {/* Stats */}
            <div className='grid grid-cols-3 gap-lg md:gap-2xl'>
              {stats.map((stat, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 24 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.5, delay: 0.35 + i * 0.1 }}
                  className='rounded-2xl p-lg md:p-xl bg-white border border-brand-teal/15 shadow-teal-sm'
                >
                  <p className='text-3xl md:text-4xl font-black mb-xs leading-none text-brand-teal font-heading'>
                    {/*
                      The first figure, CO2e avoided per bag, is what a company
                      reports from this page, so it carries the underline
                      (§19-E37). Marked by position, not by a tag: the value is
                      parsed by Counter, which a tag would break.
                    */}
                    {i === 0 ? (
                      <MarkerUnderline tone='green'>
                        <Counter target={stat.value} />
                      </MarkerUnderline>
                    ) : (
                      <Counter target={stat.value} />
                    )}
                  </p>
                  <p className='text-xs leading-snug text-brand-dark/50'>{stat.label}</p>
                  <p className='text-brand-dark/35 mt-sm text-[10px] leading-snug'>{stat.source}</p>
                </motion.div>
              ))}
            </div>
          </div>

          {/* Right: Form */}
          <div className='lg:sticky lg:top-6xl'>
            <EnterpriseForm />
          </div>
        </div>
      </section>

      {/* ── URGENCY BANNER ────────────────────────────────────────── */}
      <section className='py-5xl px-2xl relative overflow-hidden bg-brand-teal'>
        <div
          className='absolute -right-4xl -top-4xl w-72 h-72 rounded-full border border-cream opacity-10 pointer-events-none'
          aria-hidden='true'
        />
        <div
          className='absolute -left-6xl -bottom-6xl w-48 h-48 rounded-full border border-cream opacity-10 pointer-events-none'
          aria-hidden='true'
        />

        <div className='max-w-4xl mx-auto text-center relative z-10'>
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.4 }}
            className='text-xs font-black tracking-[0.25em] uppercase mb-lg text-cream/55'
          >
            {t('urgency.eyebrow')}
          </motion.p>
          <motion.h2
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className='text-3xl md:text-4xl font-black mb-xl font-heading text-cream'
          >
            {t('urgency.title')}
          </motion.h2>
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6, delay: 0.15 }}
            className='text-base md:text-lg leading-relaxed text-cream/75'
          >
            {t('urgency.body')}
          </motion.p>
        </div>
      </section>

      {/* ── FRAMEWORKS ────────────────────────────────────────────── */}
      <section className='py-6xl px-2xl bg-white'>
        <div className='max-w-7xl mx-auto'>
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className='mb-14'
          >
            <p className='text-xs font-black tracking-[0.2em] uppercase mb-md text-brand-green'>
              {t('frameworks.eyebrow')}
            </p>
            <h2 className='text-4xl md:text-5xl font-black font-heading text-brand-dark'>
              {t.rich('frameworks.title', { underlined: marks.underlined('green') })}
            </h2>
          </motion.div>

          <div className='grid sm:grid-cols-2 lg:grid-cols-4 gap-xl'>
            {frameworks.map((item, i) => (
              <FrameworkCard key={item.code} item={item} index={i} />
            ))}
          </div>
        </div>
      </section>

      {/* ── EMPLOYEE BENEFITS ─────────────────────────────────────── */}
      <section className='py-6xl px-2xl relative overflow-hidden bg-cream'>
        {/* Large watermark */}
        <p
          className='absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[10rem] md:text-[16rem] font-black pointer-events-none select-none whitespace-nowrap font-heading leading-none text-brand-teal/[.04]'
          aria-hidden='true'
        >
          IMPACT
        </p>

        <div className='max-w-7xl mx-auto relative z-10'>
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className='mb-14'
          >
            <p className='text-xs font-black tracking-[0.2em] uppercase mb-md text-brand-teal'>
              {t('employee.eyebrow')}
            </p>
            <h2 className='text-4xl md:text-5xl font-black font-heading text-brand-dark'>
              {t.rich('employee.title', { highlighted: marks.highlighted() })}
            </h2>

            {/* The turn from compliance to people, said out loud. Without it the
                register changes with nothing telling a compliance reader why an
                employee-perk section is addressed to them. */}
            <p className='text-brand-dark/70 mt-xl max-w-2xl text-base leading-relaxed'>
              {t('employee.bridge')}
            </p>
          </motion.div>

          <div className='grid sm:grid-cols-2 gap-2xl'>
            {employeePoints.map((point, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, x: i % 2 === 0 ? -24 : 24 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: i * 0.1 }}
                className='flex gap-xl rounded-2xl p-3xl bg-white border border-brand-teal/10 shadow-teal-sm'
              >
                <div className='w-12 h-12 rounded-xl flex items-center justify-center shrink-0 bg-brand-teal/[.08] text-brand-teal'>
                  {employeeIcons[i]}
                </div>
                <div>
                  <h3 className='font-bold text-lg mb-sm text-brand-dark font-heading'>
                    {point.title}
                  </h3>
                  <p className='text-sm leading-relaxed text-brand-dark/60'>{point.body}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ── BOTTOM CTA SPLIT ──────────────────────────────────────── */}
      <section className='py-6xl px-2xl relative overflow-hidden bg-brand-teal'>
        {/* Decorative blob */}
        <div
          className='absolute top-0 right-0 w-96 h-96 rounded-full opacity-[.06] pointer-events-none -translate-y-xs/3 translate-x-xs/3 bg-cream'
          aria-hidden='true'
        />

        <div className='max-w-7xl mx-auto grid lg:grid-cols-2 gap-4xl items-start relative z-10'>
          {/* Left: Pitch */}
          <motion.div
            initial={{ opacity: 0, x: -32 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.7 }}
          >
            <p className='text-xs font-black tracking-[0.2em] uppercase mb-lg text-cream/55'>
              {t('form.ctaEyebrow')}
            </p>
            <h2 className='text-4xl md:text-5xl font-black leading-tight mb-2xl font-heading text-cream'>
              {t('form.title')}.
              <br />
              <span className='text-cream/65'>{t('form.ctaSubheadline')}</span>
            </h2>
            <p className='text-base leading-relaxed mb-6xl text-cream/65'>{t('form.sub')}</p>

            {/* Trust signals */}
            <div className='space-y-md'>
              {trustPoints.map((item, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: -16 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.4, delay: 0.1 + i * 0.08 }}
                  className='flex items-center gap-md'
                >
                  <div className='w-5 h-5 rounded-full flex items-center justify-center shrink-0 bg-cream/[.12] border border-cream/35'>
                    <svg
                      className='w-3 h-3 text-cream'
                      fill='none'
                      stroke='currentColor'
                      viewBox='0 0 24 24'
                    >
                      <path
                        strokeLinecap='round'
                        strokeLinejoin='round'
                        strokeWidth={2.5}
                        d='M5 13l4 4L19 7'
                      />
                    </svg>
                  </div>
                  <span className='text-sm text-cream/80'>{item}</span>
                </motion.div>
              ))}
            </div>
          </motion.div>

          {/* Right: Form */}
          <EnterpriseForm />
        </div>
      </section>
    </div>
  );
}
