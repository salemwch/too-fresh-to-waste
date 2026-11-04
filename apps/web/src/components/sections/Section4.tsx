'use client';

import { useTranslations } from 'next-intl';

import { CircleMark } from '@/components/handdrawn';
import { useScrollReveal } from '@/hooks/useScrollReveal';

import styles from './Section4.module.css';

/** One ticket per step, in order. Kept in step with `section4.slides.stepN`. */
const STEPS = [1, 2, 3] as const;

/**
 * A sample of what the third ticket stands for: the pickup code being typed
 * into the app. The shop holds the code (the consumer's order never carries it:
 * `ConsumerPickupDetailsDto`), says it at the counter, and the customer enters
 * it to confirm (`ConfirmPickupSection`). Four digits, the shape the backend
 * issues (`generatePickupCode`). Decorative.
 */
const SAMPLE_CODE = '4827';

/**
 * "Three steps to your first bag", as three paper tickets taped to the teal
 * ground (DESIGN.md §19-E37). The third is the pickup ticket itself, code and
 * all. Each carries a handwritten word where a checkmark would go: "C'est
 * parti !", "Réservé !", "Bon appétit !".
 *
 * It was a 300vh pinned stage whose vertical scroll drove a horizontal track,
 * with the rewards riding at the end of it. Nothing is pinned or travels
 * sideways now, and the rewards have their own section below (Rewards.tsx).
 */
export default function Section4() {
  const t = useTranslations('section4');
  // data-revealed is also what the circle on "TROIS" waits for (§13.14).
  const sectionRef = useScrollReveal<HTMLElement>();

  return (
    <div className={styles['s4-wrap']}>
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
        ref={sectionRef}
        id='how-to-use'
        aria-labelledby='how-to-use-heading'
        className={styles['s4-stage']}
      >
        <div className={styles['s4-inner']}>
          <div className='sr-up'>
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

          {/*
            role='list' because the tickets drop list-style, and Safari's
            VoiceOver then stops announcing the list and each step's place in it.
            Redundant everywhere else, which is what the lint rule objects to.
          */}
          {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops list semantics under list-style: none */}
          <ol role='list' className={styles['s4-tickets']}>
            {STEPS.map((step, i) => (
              <li
                key={step}
                className='sr-up'
                style={{ '--sr-delay': `${0.6 + i * 0.45}s` } as React.CSSProperties}
              >
                <article className={styles['s4-ticket']}>
                  <span className={styles['s4-tape']} aria-hidden='true' />
                  <div className={styles['s4-row']}>
                    {/* The list gives each step its place for assistive tech. */}
                    <span className={styles['s4-num']} aria-hidden='true'>
                      {step}
                    </span>
                    <span className={styles['s4-note']} aria-hidden='true'>
                      {t(`slides.step${step}.note`)}
                    </span>
                  </div>
                  <h3 className={styles['s4-title']}>{t(`slides.step${step}.title`)}</h3>
                  <p className={styles['s4-desc']}>{t(`slides.step${step}.description`)}</p>
                  {step === 3 ? (
                    <div className={styles['s4-code']} aria-hidden='true'>
                      {/* One box per digit, as the app's code field draws them. */}
                      <span className={styles['s4-code-boxes']}>
                        {SAMPLE_CODE.split('').map((digit, at) => (
                          <span key={at} data-code-digit='' className={styles['s4-code-box']}>
                            {digit}
                          </span>
                        ))}
                      </span>
                      <span className={styles['s4-code-note']}>{t('slides.step3.codeNote')}</span>
                    </div>
                  ) : null}
                  <div className={styles['s4-perf']} aria-hidden='true' />
                  <p className={styles['s4-meta']}>{t(`slides.step${step}.meta`)}</p>
                </article>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </div>
  );
}
