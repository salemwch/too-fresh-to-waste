'use client';

import { motion } from 'framer-motion';
import { Users, Target, Heart, TrendingUp, Award } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { dashboardService } from '@/services/dashboard.service';
import { dashboardKeys, useSocialImpact } from '@/hooks/use-merchant-dashboard';
import { LocationSwitcher } from '@/components/dashboard/organization/location-switcher';
import type { MonthlyBagGoalStats, DonationStats, MonthlyGoalStatus } from '@/types/dashboard';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** The words for each cycle status the server sends (`dashboard.merchantCommunity.cycleStatus`). */
const CYCLE_STATUS_KEY = {
  active: 'cycleStatus.active',
  completed: 'cycleStatus.completed',
  archived: 'cycleStatus.archived',
} as const satisfies Record<MonthlyGoalStatus, string>;

/** The status's words, or null for a word the enum does not have (never shown raw). */
function cycleStatusKey(status: string | undefined) {
  return status !== undefined && Object.hasOwn(CYCLE_STATUS_KEY, status)
    ? CYCLE_STATUS_KEY[status as MonthlyGoalStatus]
    : null;
}

function StatCard({
  title,
  value,
  sub,
  icon: Icon,
  delay = 0,
}: {
  title: string;
  value: string;
  sub?: string;
  icon: React.ElementType;
  delay?: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay }}
      className='glass rounded-2xl p-[24px] shadow-soft relative overflow-hidden group'
    >
      <div className='absolute -top-6xl -right-6xl h-32 w-32 rounded-full bg-brand-coral/10 blur-2xl group-hover:bg-brand-coral/15 transition-colors pointer-events-none' />
      <div className='h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500 mb-lg'>
        <Icon size={18} />
      </div>
      <div className='text-xs uppercase tracking-wider text-primary-500/60 mb-xs'>{title}</div>
      <div className='font-display text-4xl text-primary-500 tracking-tight'>{value}</div>
      {sub && <p className='mt-sm text-xs text-primary-500/55'>{sub}</p>}
    </motion.div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function CommunityPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.merchantCommunity');

  const communityQuery = useQuery({
    queryKey: dashboardKeys.monthlyBagGoal(),
    queryFn: async (): Promise<MonthlyBagGoalStats> => {
      const response = await dashboardService.getMonthlyBagGoalStats();
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });

  const donationQuery = useQuery({
    queryKey: dashboardKeys.donationStats(),
    // Null when no pool exists: the fund section is then not drawn.
    queryFn: async (): Promise<DonationStats | null> => {
      const response = await dashboardService.getDonationStats();
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });

  const socialQuery = useSocialImpact();

  const community = communityQuery.data;
  const statusKey = cycleStatusKey(community?.status);
  const donations = donationQuery.data;
  const social = socialQuery.data;

  return (
    <div className='space-y-[32px]'>
      {/* Page header */}
      <div className='flex items-start justify-between gap-lg flex-wrap'>
        <div>
          <div className='text-xs uppercase tracking-[0.18em] text-primary-500/60 mb-sm'>
            {t('breadcrumb')}
          </div>
          <h1 className='font-display text-3xl md:text-4xl text-primary-500 leading-[1.05]'>
            {t('title')}
          </h1>
          <p className='mt-sm text-primary-500/65 text-sm max-w-xl'>{t('subtitle')}</p>
        </div>
        <LocationSwitcher />
      </div>

      {/* Your social impact stats */}
      <div>
        <div className='text-xs uppercase tracking-wider text-primary-500/60 mb-lg'>
          {t('yourContribution')}
        </div>
        <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[20px]'>
          <StatCard
            title={t('mealsDistributed')}
            value={fmt.compact(social?.mealsDistributed ?? 0)}
            sub={t('mealsAllTime')}
            icon={Heart}
            delay={0}
          />
          <StatCard
            title={t('peopleFed')}
            value={`~${fmt.compact(social?.peopleServedEstimate ?? 0)}`}
            sub={t('estimatedBeneficiaries')}
            icon={Users}
            delay={0.07}
          />
          <StatCard
            title={t('foodValue')}
            value={`${fmt.compact(social?.estimatedValueTnd ?? 0)} TND`}
            sub={t('foodSaved')}
            icon={Award}
            delay={0.14}
          />
          <StatCard
            title={t('weightRescued')}
            value={`${fmt.compact(social?.foodWeightKg ?? 0)} kg`}
            sub={t('wasteAvoided')}
            icon={TrendingUp}
            delay={0.21}
          />
        </div>
      </div>

      {/* Community goal */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: 0.1 }}
        className='glass rounded-2xl p-[24px] shadow-soft'
      >
        <div className='flex items-center gap-md mb-[20px]'>
          <div className='h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500'>
            <Target size={18} />
          </div>
          <div>
            <div className='text-xs uppercase tracking-wider text-primary-500/60'>
              {t('communityGoal')}
            </div>
            <div className='font-semibold text-primary-500'>
              Cycle #{community?.cycleNumber ?? MISSING_VALUE}
            </div>
          </div>
          <div className='ms-auto'>
            {/* Only once the status is known: a guessed word would be a fact. */}
            {statusKey !== null && (
              <span
                className={`text-xs px-2.5 py-xs rounded-full font-medium ${
                  community?.status === 'completed'
                    ? 'bg-primary-500 text-white'
                    : 'bg-primary-500/10 text-primary-500'
                }`}
              >
                {t(statusKey)}
              </span>
            )}
          </div>
        </div>

        <div className='flex items-end justify-between mb-sm'>
          <span className='text-sm text-primary-500/70'>
            <span className='font-semibold text-primary-500'>
              {fmt.compact(community?.currentCount ?? 0)}
            </span>{' '}
            / {fmt.compact(community?.targetCount ?? 10000)} {t('bags')}
          </span>
          <span className='font-semibold text-primary-500'>
            {community?.progressPercentage ?? 0}%
          </span>
        </div>
        <div className='h-3 w-full rounded-full bg-primary-500/[0.08] overflow-hidden'>
          <motion.div
            className='h-full rounded-full bg-gradient-to-r from-primary-500 to-[#2a5e63]'
            initial={{ width: 0 }}
            animate={{ width: `${community?.progressPercentage ?? 0}%` }}
            transition={{ duration: 1.4, ease: 'easeOut' }}
          />
        </div>
        {community && community.remaining > 0 && (
          <p className='mt-md text-xs text-primary-500/55'>
            {t('remainingGoal', { count: fmt.compact(community.remaining) })}
          </p>
        )}
      </motion.div>

      {/* Donation pool */}
      {donations && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.18 }}
          className='glass rounded-2xl p-[24px] shadow-soft'
        >
          <div className='flex items-center gap-md mb-[20px]'>
            <div className='h-10 w-10 rounded-xl bg-brand-coral/10 grid place-items-center text-brand-green'>
              <Heart size={18} />
            </div>
            <div>
              <div className='text-xs uppercase tracking-wider text-primary-500/60'>
                {t('solidarityFund')}
              </div>
              <div className='font-semibold text-primary-500'>{donations.cause}</div>
            </div>
          </div>

          <div className='grid grid-cols-2 sm:grid-cols-4 gap-lg mb-[20px]'>
            {[
              {
                label: t('collected'),
                value: `${fmt.compact(donations.totalDonations)} ${donations.currency}`,
              },
              {
                label: t('target'),
                value: `${fmt.compact(donations.targetAmount)} ${donations.currency}`,
              },
              { label: t('mealsFunded'), value: `${fmt.compact(donations.mealCount)}` },
              { label: t('contributors'), value: `${fmt.compact(donations.contributorCount)}` },
            ].map(item => (
              <div key={item.label} className='text-center p-md rounded-xl bg-primary-500/[0.04]'>
                <div className='text-xs text-primary-500/55 mb-xs'>{item.label}</div>
                <div className='font-semibold text-primary-500 text-sm'>{item.value}</div>
              </div>
            ))}
          </div>

          <div className='flex items-end justify-between mb-sm'>
            {/* The pool never ends: one not active is a round the old season
                stop left complete, not a collection running today. */}
            <span className='text-xs text-primary-500/60'>
              {t(donations.status === 'active' ? 'collectionProgress' : 'goalReached')}
            </span>
            <span className='font-semibold text-brand-green'>{donations.progressPercentage}%</span>
          </div>
          <div className='h-2 w-full rounded-full bg-primary-500/[0.08] overflow-hidden'>
            <motion.div
              className='h-full rounded-full bg-brand-coral'
              initial={{ width: 0 }}
              animate={{ width: `${donations.progressPercentage}%` }}
              transition={{ duration: 1.2, ease: 'easeOut' }}
            />
          </div>
        </motion.div>
      )}
    </div>
  );
}
