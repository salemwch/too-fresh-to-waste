import { getTranslations } from 'next-intl/server';

import { InkGoal, marks } from '@/components/handdrawn';
import { formatCount, formatDecimal } from '@/lib/format';
import { cn } from '@/lib/utils';

import { GOAL_DRAWING, barWidthPercent, goalCards, type GoalCardModel } from './goals-model';

import type { DonationGoalProgress } from '@foodwaste/shared';
import type { ReactNode } from 'react';

const strong = (chunks: ReactNode) => <b className='font-heading font-bold'>{chunks}</b>;
const chosen = (chunks: ReactNode) => <b className='font-bold text-brand-green'>{chunks}</b>;

interface GoalsSectionProps {
  locale: string;
  /** Each goal's current round, or null when the API could not be read. */
  goals: readonly DonationGoalProgress[] | null;
}

/**
 * The five goals, open at once, in sequence order: what each buys, its price,
 * and how far its round has come, from `GET /donations/stats`. A goal the API
 * gave no round for (or every goal, when the request failed) shows its name
 * and drawing only, with one line saying the amounts are not available: never
 * a zero that would claim no one gave.
 */
export async function GoalsSection({ locale, goals }: GoalsSectionProps) {
  const t = await getTranslations({ locale, namespace: 'humanityMission.goals' });
  const cards = goalCards(goals);
  const missing = cards.some(card => card.progress === null);

  const money = (amount: number) => t('money', { amount: formatDecimal(locale, amount, 2) });

  const card = ({ category, progress }: GoalCardModel, index: number) => {
    const title = progress
      ? t(`items.${category}.title`, { count: progress.targetCount })
      : t(`items.${category}.name`);
    const raised = progress
      ? { current: money(progress.currentAmount), target: money(progress.targetAmount) }
      : null;

    return (
      <li
        key={category}
        data-goal-card={category}
        className={cn(
          'flex flex-col gap-sm rounded-xl bg-cream p-lg lg:col-span-2',
          // Three on the first row, the last two centred under them.
          index === 3 && 'lg:col-start-2',
        )}
      >
        <div className='flex items-center gap-md'>
          <InkGoal name={GOAL_DRAWING[category]} tone='green' className='size-16' />
          <div>
            <h3 className='font-heading text-lg font-bold leading-snug'>{title}</h3>
            {progress && (
              <p className='text-sm text-primary-500/75'>
                {t('each', { price: money(progress.itemPrice) })}
              </p>
            )}
          </div>
        </div>
        <p className='flex-1 text-base leading-relaxed text-primary-500/80'>
          {t(`items.${category}.why`)}
        </p>
        {progress && raised && (
          <>
            <div
              role='progressbar'
              aria-label={title}
              aria-valuemin={0}
              aria-valuemax={progress.targetAmount}
              aria-valuenow={progress.currentAmount}
              aria-valuetext={t.markup('raised', { ...raised, b: chunks => chunks })}
              className='h-3.5 overflow-hidden rounded-full border-2 border-primary-500 bg-primary-50'
            >
              <div
                data-bar-fill
                className='h-full rounded-full bg-brand-green'
                style={{ width: `${barWidthPercent(progress.percent)}%` }}
              />
            </div>
            <p className='flex justify-between gap-sm text-sm tabular-nums'>
              <span>{t.rich('raised', { ...raised, b: strong })}</span>
              <span>
                {t('funded', {
                  funded: formatCount(locale, progress.itemsFunded),
                  total: formatCount(locale, progress.targetCount),
                })}
              </span>
            </p>
          </>
        )}
      </li>
    );
  };

  return (
    <section aria-labelledby='humanity-goals' className='bg-white px-lg py-5xl text-primary-500'>
      <div className='mx-auto max-w-6xl'>
        <div className='sr-up mx-auto max-w-3xl text-center'>
          <p className='text-sm font-semibold uppercase tracking-wider'>{t('eyebrow')}</p>
          <h2 id='humanity-goals' className='mt-sm font-heading text-3xl font-bold md:text-4xl'>
            {t.rich('title', { underlined: marks.underlined('sky') })}
          </h2>
          <p className='mt-md text-md leading-relaxed'>{t('intro')}</p>
          {missing && (
            <p data-goals-unavailable className='mt-md text-md font-medium'>
              {t('unavailable')}
            </p>
          )}
        </div>

        <ul className='mt-3xl grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-6'>
          {cards.map(card)}
        </ul>

        <p className='mt-2xl text-center text-md'>{t.rich('choose', { b: chosen })}</p>
      </div>
    </section>
  );
}
