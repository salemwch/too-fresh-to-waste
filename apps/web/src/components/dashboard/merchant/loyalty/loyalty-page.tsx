'use client';

import { useId, useMemo, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import {
  Award,
  Star,
  ShoppingBag,
  Gift,
  Copy,
  Share2,
  Flame,
  Target,
  CircleAlert,
  Heart,
  Lock,
  Check,
  Users,
  Zap,
} from 'lucide-react';
import { PointReasonCode, type PointTransaction } from '@foodwaste/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import {
  useLoyaltyAccount,
  useLoyaltyStats,
  useGamification,
  useReferralCode,
  useDonationHistory,
  useDonatePoints,
} from '@/hooks/use-loyalty';
import { TIER_CONFIG, toLoyaltyTier, type LoyaltyTier } from '@/types/loyalty';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import { seasonBonusesUsedUp } from '@/lib/streak-season';
import { toastFailure } from '@/lib/failure-toast';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import { MerchantErrorState } from '@/components/dashboard/merchant/merchant-error-state';

// ─── Skeletons ──────────────────────────────────────────────────────────────

function LoyaltySkeleton() {
  return (
    <div className='space-y-2xl'>
      <div className='grid grid-cols-2 lg:grid-cols-4 gap-lg'>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className='glass rounded-2xl p-[24px] shadow-soft'>
            <Skeleton className='h-4 w-20 mb-md' />
            <Skeleton className='h-8 w-16' />
          </div>
        ))}
      </div>
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <Skeleton className='h-6 w-48 mb-lg' />
        <Skeleton className='h-4 w-full' />
        <Skeleton className='h-8 w-full mt-md' />
      </div>
    </div>
  );
}

// ─── Error states ───────────────────────────────────────────────────────────

/** A section that failed on its own: the rest of the page keeps working (DESIGN.md §15.4). */
function SectionError({ failure, onRetry }: { failure: FailureCopy; onRetry: () => void }) {
  const tCommon = useTranslations('common');
  return (
    <div
      role='alert'
      className='flex flex-col items-center justify-center py-lg gap-sm text-center'
    >
      <CircleAlert className='size-10 text-muted-foreground' aria-hidden='true' />
      <div className='space-y-xxs'>
        <p className='text-sm text-muted-foreground'>{failure.message}</p>
        <FailureReference reference={failure.reference} />
      </div>
      <Button variant='outline' size='sm' onClick={onRetry}>
        {tCommon('retry')}
      </Button>
    </div>
  );
}

// ─── Tier Progress ──────────────────────────────────────────────────────────

const TIER_ORDER: LoyaltyTier[] = ['Bronze', 'Silver', 'Gold', 'Platinum'];

type TierKey = 'bronze' | 'silver' | 'gold' | 'platinum';

/** The message key of a tier's name under `tier.names`: `Gold` -> `gold`. */
const tierKey = (tier: LoyaltyTier): TierKey => tier.toLowerCase() as TierKey;

function TierProgress({
  currentTier,
  totalPoints,
}: {
  currentTier: LoyaltyTier;
  totalPoints: number;
}) {
  const t = useTranslations('dashboard.loyalty');
  const labelId = useId();
  const currentIdx = TIER_ORDER.indexOf(currentTier);
  const nextTier = currentIdx < TIER_ORDER.length - 1 ? TIER_ORDER[currentIdx + 1] : null;
  const nextThreshold = nextTier
    ? TIER_CONFIG[nextTier].threshold
    : TIER_CONFIG[currentTier].threshold;
  const currentThreshold = TIER_CONFIG[currentTier].threshold;
  const share = ((totalPoints - currentThreshold) / (nextThreshold - currentThreshold)) * 100;
  // Clamped both ways: points below the tier's threshold (a tier kept after
  // points were spent) read 0, never a negative width, and a missing total
  // reads 0, never NaN.
  const clamped = Number.isFinite(share) ? Math.max(0, Math.min(100, share)) : 0;
  const progress = nextTier ? clamped : 100;

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <div className='flex items-center justify-between mb-lg'>
        <div>
          <h3 id={labelId} className='font-semibold text-sm'>
            {t('stats.currentTier')}
          </h3>
          <div className='flex items-center gap-sm mt-xs'>
            <div
              className='size-6 rounded-full flex items-center justify-center'
              style={{ backgroundColor: TIER_CONFIG[currentTier].color + '30' }}
            >
              <Award className='size-4' style={{ color: TIER_CONFIG[currentTier].color }} />
            </div>
            <span
              className='font-display text-xl font-bold'
              style={{ color: TIER_CONFIG[currentTier].color }}
            >
              {t(`tier.names.${tierKey(currentTier)}`)}
            </span>
          </div>
        </div>
        {nextTier && (
          <div className='text-end'>
            <p className='text-xs text-muted-foreground'>{t('stats.nextTier')}</p>
            <p className='text-sm font-semibold' style={{ color: TIER_CONFIG[nextTier].color }}>
              {t(`tier.names.${tierKey(nextTier)}`)}
            </p>
          </div>
        )}
      </div>

      {/* Progress bar */}
      <div
        className='w-full h-3 rounded-full bg-muted overflow-hidden'
        role='progressbar'
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress)}
      >
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${progress}%` }}
          transition={{ duration: 1, ease: 'easeOut' }}
          className='h-full rounded-full'
          style={{ backgroundColor: TIER_CONFIG[currentTier].color }}
        />
      </div>
      <p className='text-xs text-muted-foreground mt-sm'>
        {nextTier
          ? t('tier.progress', { current: totalPoints, target: nextThreshold })
          : t('tier.maxTier')}
      </p>

      {/* Tier milestones */}
      <div className='flex justify-between mt-lg'>
        {TIER_ORDER.map((tier, i) => {
          const isReached = i <= currentIdx;
          return (
            <div key={tier} className='flex flex-col items-center gap-xs'>
              <div
                className={`size-8 rounded-full flex items-center justify-center border-2 transition-colors ${
                  isReached ? 'border-transparent' : 'border-muted bg-muted/50'
                }`}
                style={
                  isReached
                    ? {
                        backgroundColor: TIER_CONFIG[tier].color + '20',
                        borderColor: TIER_CONFIG[tier].color,
                      }
                    : {}
                }
              >
                {isReached ? (
                  <Check className='size-4' style={{ color: TIER_CONFIG[tier].color }} />
                ) : (
                  <Lock className='size-3 text-muted-foreground' />
                )}
              </div>
              <span className={`text-xs ${isReached ? 'font-medium' : 'text-muted-foreground'}`}>
                {t(`tier.names.${tierKey(tier)}`)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Badges Section ─────────────────────────────────────────────────────────

function BadgesSection() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.loyalty.badges');
  const { data: account } = useLoyaltyAccount();
  const badges = account?.badges || [];

  if (badges.length === 0) return null;

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <h3 className='font-display text-lg text-primary-500 font-semibold mb-xs'>{t('title')}</h3>
      <p className='text-xs text-muted-foreground mb-lg'>{t('subtitle')}</p>
      <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-md'>
        {badges.map(badge => (
          <motion.div
            key={badge.type}
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            className='flex flex-col items-center gap-1.5 p-md rounded-xl bg-primary-500/[0.04] hover:bg-primary-500/[0.08] transition-colors'
          >
            <div className='size-10 rounded-full bg-amber-500/10 flex items-center justify-center'>
              <Star className='size-5 text-amber-500' />
            </div>
            <span className='text-xs font-medium text-center truncate w-full'>{badge.name}</span>
            <span className='text-[10px] text-muted-foreground'>
              {fmt.date(badge.earnedAt) ?? MISSING_VALUE}
            </span>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

// ─── Referral Section ───────────────────────────────────────────────────────

function ReferralSection() {
  const t = useTranslations('dashboard.loyalty.referral');
  const { data: code } = useReferralCode();

  function handleCopy() {
    if (!code) return;
    void navigator.clipboard.writeText(code);
    toast.success(t('copied'));
  }

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <h3 className='font-display text-lg text-primary-500 font-semibold mb-xs'>{t('title')}</h3>
      <p className='text-xs text-muted-foreground mb-lg'>{t('subtitle')}</p>

      <div className='flex items-center gap-sm'>
        <div className='flex-1 rounded-xl border border-border bg-muted/30 px-lg py-2.5'>
          <p className='text-xs text-muted-foreground'>{t('code')}</p>
          <p className='font-mono text-sm font-semibold tracking-wider mt-xxs'>{code || '---'}</p>
        </div>
        <Button
          variant='outline'
          size='icon'
          onClick={handleCopy}
          disabled={!code}
          className='shrink-0 size-10'
        >
          <Copy className='size-4' />
        </Button>
        <Button
          variant='outline'
          size='icon'
          onClick={() => {
            if (!code) return;
            void navigator.share?.({ text: code }).catch(() => {});
          }}
          disabled={!code}
          className='shrink-0 size-10'
        >
          <Share2 className='size-4' />
        </Button>
      </div>
    </div>
  );
}

// ─── Gamification Section ───────────────────────────────────────────────────

export function GamificationSection() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.loyalty');
  const failureCopy = useFailureCopy();
  const { data: gamification, isLoading, isError, error, refetch } = useGamification();

  if (isLoading) {
    return (
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <Skeleton className='h-6 w-32 mb-lg' />
        <div className='grid grid-cols-2 gap-lg'>
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className='h-20 w-full rounded-xl' />
          ))}
        </div>
      </div>
    );
  }

  if (isError && !gamification) {
    return (
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <h3 className='font-display text-lg text-primary-500 font-semibold'>
          {t('gamification.title')}
        </h3>
        <SectionError
          failure={failureCopy(error, t('gamification.loadError'))}
          onRetry={() => void refetch()}
        />
      </div>
    );
  }

  if (!gamification) return null;

  // GET /loyalty/gamification (GamificationService.getGamificationStats).
  const { loginStreak, purchaseStreak, friendReferrals, businessReferrals, reviews } = gamification;
  const progressCards = [
    {
      label: t('gamification.loginStreak'),
      value: t('gamification.streakDays', { count: loginStreak.currentStreak }),
      sub: t('gamification.best', { count: loginStreak.longestStreak }),
      icon: Flame,
      color: 'text-orange-500',
    },
    {
      label: t('gamification.purchaseStreak'),
      value: t('gamification.bagsProgress', {
        current: purchaseStreak.bagsThisPeriod,
        target: purchaseStreak.bagsRequired,
      }),
      // Once the season's six bonuses are paid, no window can pay another.
      sub: seasonBonusesUsedUp(purchaseStreak)
        ? t('gamification.seasonDone')
        : t('gamification.daysLeft', { count: purchaseStreak.daysRemaining }),
      icon: Target,
      color: 'text-blue-500',
    },
    {
      label: t('stats.referrals'),
      value: fmt.count(friendReferrals.completed + businessReferrals.completed),
      sub: t('gamification.pending', {
        count: friendReferrals.pending + businessReferrals.pending,
      }),
      icon: Users,
      color: 'text-violet-500',
    },
    {
      label: t('gamification.reviewsWritten'),
      value: fmt.count(reviews.totalReviews),
      sub: t('gamification.pointsEarned', { count: reviews.totalPointsFromReviews }),
      icon: Zap,
      color: 'text-amber-500',
    },
  ];

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <h3 className='font-display text-lg text-primary-500 font-semibold mb-xs'>
        {t('gamification.title')}
      </h3>
      <p className='text-xs text-muted-foreground mb-lg'>{t('gamification.subtitle')}</p>

      <div className='grid grid-cols-2 gap-md'>
        {progressCards.map((card, i) => {
          const Icon = card.icon;
          return (
            <motion.div
              key={card.label}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.08 }}
              className='rounded-xl border border-border p-md'
            >
              <div className='flex items-center gap-sm mb-sm'>
                <Icon className={`size-4 ${card.color}`} />
                <span className='text-xs text-muted-foreground'>{card.label}</span>
              </div>
              <p className='font-display text-xl font-bold text-primary-500'>{card.value}</p>
              <p className='text-xs text-muted-foreground mt-xxs'>{card.sub}</p>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Donation Section ───────────────────────────────────────────────────────

/** How many donations the section lists, newest first. */
const RECENT_DONATIONS = 5;
const NO_DONATIONS: readonly PointTransaction[] = Object.freeze([]);

/** Sort time of a row; an unparseable date sorts as the oldest, never as NaN. */
function donatedAt(row: PointTransaction): number {
  const time = Date.parse(row.createdAt);
  return Number.isNaN(time) ? 0 : time;
}

/**
 * What the backend has stored in `reason` for a donation with no message,
 * unchanged since the first release.
 */
const DONATION_DEFAULT_REASON = 'Donated to community food relief';

/**
 * What the donor wrote, or null. A `DONATION_MESSAGE` row carries the donor's
 * words in `reason`; a `DONATION` row holds the English default there, which
 * is not a message. A row stored before reason codes existed holds either one,
 * so it is the donor's words unless it is that default.
 */
function donationMessage(row: PointTransaction): string | null {
  const text = typeof row.reason === 'string' ? row.reason.trim() : '';
  if (text === '') return null;
  if (row.reasonCode === PointReasonCode.DONATION_MESSAGE) return text;
  if (row.reasonCode === undefined || row.reasonCode === null) {
    return text === DONATION_DEFAULT_REASON ? null : text;
  }
  return null;
}

function DonationRow({ donation }: { donation: PointTransaction }) {
  const fmt = useFormat();
  const t = useTranslations('dashboard.loyalty.donations');
  const message = donationMessage(donation);
  // A donation is stored as a negative amount: the points left the balance.
  const points = Number.isFinite(donation.amount) ? Math.abs(donation.amount) : null;

  return (
    <li className='flex items-center justify-between gap-md rounded-lg border border-border p-md'>
      <div className='flex items-center gap-md min-w-0'>
        <div className='size-8 shrink-0 rounded-full bg-pink-500/10 flex items-center justify-center'>
          <Heart className='size-4 text-pink-500' aria-hidden='true' />
        </div>
        <div className='min-w-0'>
          <p className='text-sm font-medium'>
            {points === null ? MISSING_VALUE : t('points', { count: points })}
          </p>
          <p className='text-xs text-muted-foreground'>
            {fmt.date(donation.createdAt) ?? MISSING_VALUE}
          </p>
        </div>
      </div>
      {message !== null && (
        <p className='text-xs text-muted-foreground italic max-w-[200px] truncate' title={message}>
          {t('quote', { message })}
        </p>
      )}
    </li>
  );
}

export function DonationSection() {
  const t = useTranslations('dashboard.loyalty.donations');
  const failureCopy = useFailureCopy();
  const { data: donations, isLoading, isError, error, refetch } = useDonationHistory();
  const { data: stats } = useLoyaltyStats();
  const donatePoints = useDonatePoints();
  const [donateDialogOpen, setDonateDialogOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [message, setMessage] = useState('');
  const amountId = useId();
  const anonymousId = useId();
  const messageId = useId();

  // The backend returns the history oldest first; the section shows the latest.
  const recent = useMemo(
    () =>
      donations
        ? [...donations].sort((a, b) => donatedAt(b) - donatedAt(a)).slice(0, RECENT_DONATIONS)
        : NO_DONATIONS,
    [donations],
  );

  function handleDonate(e: FormEvent) {
    e.preventDefault();
    donatePoints.mutate(
      {
        amount: Number(amount),
        ...(isAnonymous ? { isAnonymous } : {}),
        ...(message ? { message } : {}),
      },
      {
        onSuccess: () => {
          toast.success(t('success'));
          setDonateDialogOpen(false);
          setAmount('');
          setMessage('');
          setIsAnonymous(false);
        },
        onError: failure => toastFailure(failureCopy(failure, t('error'))),
      },
    );
  }

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <div className='flex items-center justify-between mb-lg'>
        <div>
          <h3 className='font-display text-lg text-primary-500 font-semibold'>{t('title')}</h3>
          <p className='text-xs text-muted-foreground'>{t('subtitle')}</p>
        </div>
        <Dialog open={donateDialogOpen} onOpenChange={setDonateDialogOpen}>
          <DialogTrigger asChild>
            <Button size='sm' className='bg-primary-500 hover:bg-primary-500/90 text-white'>
              <Heart className='size-4 me-sm' />
              {t('donate')}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('donate')}</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleDonate} className='space-y-lg'>
              <div className='space-y-sm'>
                <Label htmlFor={amountId}>{t('amount')}</Label>
                <Input
                  id={amountId}
                  type='number'
                  inputMode='numeric'
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  required
                  min={1}
                  step={1}
                  // The balance caps the amount here, before the server refuses it.
                  {...(stats ? { max: stats.availablePoints } : {})}
                />
              </div>
              <div className='flex items-center gap-sm'>
                <input
                  type='checkbox'
                  id={anonymousId}
                  checked={isAnonymous}
                  onChange={e => setIsAnonymous(e.target.checked)}
                  className='rounded'
                />
                <Label htmlFor={anonymousId} className='text-sm cursor-pointer'>
                  {t('anonymous')}
                </Label>
              </div>
              <div className='space-y-sm'>
                <Label htmlFor={messageId}>{t('message')}</Label>
                <Input id={messageId} value={message} onChange={e => setMessage(e.target.value)} />
              </div>
              <DialogFooter>
                <Button
                  type='submit'
                  disabled={donatePoints.isPending || !amount}
                  className='bg-primary-500 hover:bg-primary-500/90 text-white'
                >
                  {donatePoints.isPending ? t('submitting') : t('submit')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <ul className='space-y-sm' aria-hidden='true' data-testid='donations-skeleton'>
          {Array.from({ length: 3 }).map((_, i) => (
            <li key={i} className='flex items-center gap-md rounded-lg border border-border p-md'>
              <Skeleton className='size-8 shrink-0 rounded-full' />
              <div className='space-y-xs'>
                <Skeleton className='h-4 w-24' />
                <Skeleton className='h-3 w-16' />
              </div>
            </li>
          ))}
        </ul>
      ) : isError && !donations ? (
        <SectionError failure={failureCopy(error, t('loadError'))} onRetry={() => void refetch()} />
      ) : recent.length === 0 ? (
        <div className='flex flex-col items-center justify-center py-lg gap-sm text-center'>
          <Heart className='size-10 text-muted-foreground' aria-hidden='true' />
          <h4 className='text-md font-semibold'>{t('noDonations')}</h4>
          <p className='text-sm text-muted-foreground max-w-xs'>{t('emptyDescription')}</p>
        </div>
      ) : (
        <ul className='space-y-sm'>
          {recent.map((donation, index) => (
            <DonationRow key={`${donation.createdAt}-${index}`} donation={donation} />
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── Main Loyalty Page ──────────────────────────────────────────────────────

export function LoyaltyPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.loyalty');
  const failureCopy = useFailureCopy();
  const { data: stats, isLoading, isError, error, refetch } = useLoyaltyStats();

  if (isLoading) return <LoyaltySkeleton />;
  if (isError) {
    return (
      <MerchantErrorState failure={failureCopy(error, t('error'))} onRetry={() => void refetch()} />
    );
  }
  if (!stats) {
    return (
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <div className='flex flex-col items-center justify-center py-6xl gap-md text-center'>
          <Award className='size-12 text-muted-foreground' />
          <h3 className='text-md font-semibold'>{t('empty.title')}</h3>
          <p className='text-sm text-muted-foreground max-w-xs'>{t('empty.description')}</p>
        </div>
      </div>
    );
  }

  const currentTier = toLoyaltyTier(stats.currentTier);
  const statCards = [
    { label: t('stats.totalPoints'), value: fmt.count(stats.totalPoints), icon: Star },
    { label: t('stats.bagsSaved'), value: fmt.count(stats.totalBagsSaved), icon: ShoppingBag },
    { label: t('stats.ordersCount'), value: fmt.count(stats.totalOrdersCount), icon: Gift },
    {
      label: t('stats.availablePoints'),
      value: fmt.count(stats.availablePoints),
      icon: Award,
    },
  ];

  return (
    <div className='space-y-2xl'>
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        <h1 className='font-display text-3xl md:text-4xl text-primary-500 font-bold'>
          {t('title')}
        </h1>
        <p className='text-sm text-muted-foreground mt-xs'>{t('subtitle')}</p>
      </motion.div>

      {/* Stats cards */}
      <div className='grid grid-cols-2 lg:grid-cols-4 gap-lg'>
        {statCards.map((card, i) => {
          const Icon = card.icon;
          return (
            <motion.div
              key={card.label}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.08, duration: 0.3 }}
              className='glass rounded-2xl p-[24px] shadow-soft relative overflow-hidden'
            >
              <div className='absolute -top-lg -end-lg w-20 h-20 rounded-full bg-brand-coral/10 blur-2xl' />
              <div className='relative'>
                <div className='h-11 w-11 rounded-xl bg-primary-500/[0.08] flex items-center justify-center mb-md'>
                  <Icon className='size-5 text-primary-500' />
                </div>
                <p className='text-xs text-muted-foreground'>{card.label}</p>
                <p className='font-display text-2xl text-primary-500 font-bold mt-xs'>
                  {card.value}
                </p>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Tier progress: left out for a tier this build does not know */}
      {currentTier !== null && (
        <TierProgress currentTier={currentTier} totalPoints={stats.totalPoints} />
      )}

      {/* Two-column layout for badges + referral */}
      <div className='grid grid-cols-1 lg:grid-cols-2 gap-2xl'>
        <BadgesSection />
        <ReferralSection />
      </div>

      {/* Gamification */}
      <GamificationSection />

      {/* Donations */}
      <DonationSection />
    </div>
  );
}
