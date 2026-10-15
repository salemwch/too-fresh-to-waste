'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Image from 'next/image';
import { HeartHandshake, Sparkles, Trophy } from 'lucide-react';

import { CircleMark } from '@/components/handdrawn';

import styles from './Section4.module.css';

interface StepCard {
  id: number;
  icon: string;
  iconAlt: string;
}

const STEP_CARDS: StepCard[] = [
  { id: 1, icon: '/icons/browsing.png', iconAlt: 'Browse offers' },
  { id: 2, icon: '/icons/booking.png', iconAlt: 'Reserve a bag' },
  { id: 3, icon: '/icons/order.png', iconAlt: 'Collect your food' },
];

const REWARD_CARDS = [
  { key: 'points', Icon: Sparkles },
  { key: 'families', Icon: HeartHandshake },
  { key: 'prize', Icon: Trophy },
] as const;

export default function Section4() {
  const t = useTranslations('section4');
  const tr = useTranslations('rewards');
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const [introVisible, setIntroVisible] = useState(false);

  useEffect(() => {
    const wrap = wrapRef.current;
    const track = trackRef.current;
    const stage = stageRef.current;
    if (!wrap || !track || !stage) return;

    let raf = 0;
    let running = false;
    /*
     * Which way the track travels. In Arabic the row starts at the right and
     * overflows to the left, so it must move right (positive) to bring the
     * later cards in. A negative shift there pushed every card off the left
     * edge and left the rewards panel unreachable, with nothing on screen by
     * the end of the pin.
     */
    const travel = getComputedStyle(track).direction === 'rtl' ? 1 : -1;
    function update() {
      const rect = wrap!.getBoundingClientRect();
      /*
       * Measure against the stage, not the viewport. A sticky element stays
       * pinned for `wrapHeight - stageHeight`. Using innerHeight here would
       * finish the horizontal travel before the pin released, leaving the last
       * stretch of scroll parked on a static frame.
       */
      const total = wrap!.offsetHeight - stage!.offsetHeight;
      const progress = total > 0 ? Math.max(0, Math.min(1, -rect.top / total)) : 0;
      const maxShift = track!.scrollWidth - window.innerWidth;
      track!.style.transform = `translateX(${travel * progress * Math.max(0, maxShift)}px)`;

      // scaleX rather than width: it stays on the compositor and never lays out
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${progress})`;

      /*
       * Reveal on arrival, not on travel. The header is persistent now, so
       * gating it on `progress > 0` left it blank for the whole approach and it
       * only appeared once the pin had already started.
       */
      if (!introVisible && rect.top < window.innerHeight * 0.85) setIntroVisible(true);

      raf = requestAnimationFrame(update);
    }

    /*
     * The frame loop only runs while the section is near the screen. It used
     * to run on every frame of every page view, from load to unload, measuring
     * and writing transforms for a section that was usually far away.
     */
    const start = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(update);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    // No observer (old browsers, jsdom): run as before rather than never.
    if (typeof IntersectionObserver === 'undefined') {
      start();
      return stop;
    }

    const observer = new IntersectionObserver(
      entries => {
        // One target, but a fast scroll can deliver an enter and a leave in
        // one batch; the last entry is where the section is now.
        const latest = entries[entries.length - 1];
        if (latest?.isIntersecting) start();
        else stop();
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(wrap);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [introVisible]);

  return (
    <>
      {/*
        The wrapper carries the teal, not just the stage. The stage is sized to
        its content and is shorter than the viewport, so during the pin the
        strip below it is the wrapper - and painting that cream left a large
        empty band under the cards for most of the scroll. Teal here means the
        ground reads as one continuous section however tall the stage is.
      */}
      <div ref={wrapRef} className={styles['s4-scroll-wrap']}>
        {/*
          The wave lives on the wrapper, not on `.s4-pinned`. The pinned
          section carries `overflow: hidden` so the horizontal track can run
          off-screen without widening the page, and that clip also swallowed
          this wave, which sits entirely above the section's own box.
        */}
        <svg
          xmlns='http://www.w3.org/2000/svg'
          viewBox='0 0 1440 320'
          className={styles['s4-wave']}
          preserveAspectRatio='none'
          aria-hidden='true'
        >
          <path
            className='fill-primary-500'
            d='M 0 270 L 0 185.52490399562885 C 102.85714285714286 185.52490399562885 102.85714285714286 278.99517607344757 205.71428571428572 278.99517607344757 C 308.57142857142856 278.99517607344757 308.57142857142856 202.65754578736295 411.42857142857144 202.65754578736295 C 514.2857142857142 202.65754578736295 514.2857142857142 211.86036557464226 617.1428571428571 211.86036557464226 C 720 211.86036557464226 720 155.39411761119555 822.8571428571429 155.39411761119555 C 925.7142857142858 155.39411761119555 925.7142857142858 242.90942100346388 1028.5714285714287 242.90942100346388 C 1131.4285714285716 242.90942100346388 1131.4285714285716 227.68305379355218 1234.2857142857142 227.68305379355218 C 1337.142857142857 227.68305379355218 1337.142857142857 242.284257936268 1440 242.284257936268 C 1440 242.284257936268 1440 320 1440 320 L 1440 320 L 0 320 Z'
          />
        </svg>

        <section
          ref={stageRef}
          id='how-to-use'
          className={styles['s4-pinned']}
          aria-labelledby='how-to-use-heading'
        >
          {/*
            The title is stage furniture, not a track panel. As the first item
            in the track it scrolled away, which left the top of a 100vh stage
            empty for the rest of the pin - the dead space this section kept
            being accused of. Persistent, it holds that space with content.

            It also no longer renders an eyebrow: there is no section4.eyebrow
            key, so the eyebrow was printing t('title') and the same sentence
            appeared twice, once small and once large.
          */}
          {/*
            data-revealed is the hook the hand-drawn marks wait for (§13.14).
            This section has no useScrollReveal: introVisible already fires
            when the header arrives, so it drives both, with no second observer.
          */}
          <div
            className={`${styles['s4-stage-header']} ${introVisible ? styles['s4-stage-header--visible'] : ''}`}
            {...(introVisible ? { 'data-revealed': 'true' } : {})}
          >
            <h2 id='how-to-use-heading' className={styles['s4-heading']}>
              {t.rich('title', {
                circled: chunks => (
                  <CircleMark tone='cream' play='reveal' delay={600}>
                    {chunks}
                  </CircleMark>
                ),
              })}
            </h2>
            <p className={styles['s4-sub']}>{t('description')}</p>
          </div>

          {/* Horizontal track */}
          <div ref={trackRef} className={styles['s4-track']}>
            {/* Step cards - exact same design */}
            {STEP_CARDS.map((card, i) => (
              <div key={card.id} className={styles['s4-card-slot']}>
                {/*
                  Absolutely positioned so the slot keeps its 200px box. Adding
                  it to the flow would make the step slots taller than the
                  rewards grid, and the two stopped lining up - the misalignment
                  that was reported earlier.
                */}
                <span className={styles['s4-step-num']} aria-hidden='true'>
                  {String(i + 1).padStart(2, '0')}
                </span>
                <article className={styles['card-wrapper']}>
                  <div className={styles['card-circle']}>
                    <Image
                      src={card.icon}
                      alt={card.iconAlt}
                      width={32}
                      height={32}
                      className={styles['card-circle-icon']}
                      loading='lazy'
                    />
                  </div>
                  <div className={styles['card']}>
                    <h3 className={styles['card-title']}>{t(`slides.step${card.id}.title`)}</h3>
                    <p className={styles['card-desc']}>{t(`slides.step${card.id}.description`)}</p>
                  </div>
                </article>
              </div>
            ))}

            {/*
              The rewards copy is a panel in the horizontal flow, reached
              between the last step card and the first reward card - the same
              shape as the intro panel that opens the track.

              It used to be absolutely positioned at bottom:100% above the
              grid, floating outside the flow. That is what forced the stage's
              160px top padding: the header hung 141px above the track and the
              section's overflow:hidden clipped it below that. In the flow it
              costs no vertical room at all, so the cards can sit near the wave.
            */}
            <div className={styles['s4-rewards-intro']}>
              <p className={styles['s4-r-eyebrow']}>{tr('eyebrow')}</p>
              <h3 className={styles['s4-r-heading']}>{tr('title')}</h3>
              <p className={styles['s4-r-sub']}>{tr('description')}</p>
            </div>

            <div className={styles['s4-rewards-slot']}>
              <div className={styles['s4-rewards-inner']}>
                <div className={styles['s4-r-grid']}>
                  {REWARD_CARDS.map(({ key, Icon }) => (
                    <div key={key} className={styles['s4-r-card']}>
                      {/*
                        shrink-0 is load-bearing: the card is a flex column, so
                        the icon is a flex item and defaults to flex-shrink:1.
                        On the one card whose body overflows, the SVG was the
                        thing that gave, which is why only "A child gets what
                        they need" had a visibly smaller icon than its siblings.
                      */}
                      <Icon
                        className='text-secondary size-7 shrink-0'
                        strokeWidth={1.5}
                        aria-hidden='true'
                      />
                      <h4 className={styles['s4-r-card-title']}>{tr(`${key}.label`)}</h4>
                      <p className={styles['s4-r-card-body']}>{tr(`${key}.body`)}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/*
            Scroll position for a track that runs off both edges. Decorative
            only: it reports the same thing the cards already show, so it is
            hidden from assistive tech rather than announced as a live value.
          */}
          <div className={styles['s4-progress']} aria-hidden='true'>
            <span ref={fillRef} className={styles['s4-progress-fill']} />
          </div>
        </section>
      </div>
    </>
  );
}
