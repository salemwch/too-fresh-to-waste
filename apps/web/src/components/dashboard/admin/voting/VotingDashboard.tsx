'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@foodwaste/ui';
import {
  ballotCloseInstant,
  CycleStatus,
  hasBallotClosed,
  resolveSeasonDiscountPercent,
  seasonLastInstant,
} from '@foodwaste/shared';
import { votingAdminService } from '@/services/voting.service';
import { toast } from 'sonner';
import type { CycleStatsData, VotingCycleRow } from '@/types/voting';
import { formatCount, seasonProgressPercent } from '@/lib/format';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import { toastFailure } from '@/lib/failure-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { AutoNextSeasonSwitch } from './AutoNextSeasonSwitch';

type PrizeResult = CycleStatsData['results'][number];

const NO_RESULTS: readonly PrizeResult[] = Object.freeze([]);

/**
 * The prizes as the tally ranks them: one person one vote, the most voters
 * first, and a tie to the prize listed first in the season. A result for a
 * prize the season no longer lists goes after the listed ones. The stats route
 * leaves out prizes nobody voted for, so with no votes at all the list is empty
 * and the card says "noVotes" rather than naming a leader.
 */
function rankByVotes(
  results: readonly PrizeResult[] | undefined,
  prizes: VotingCycleRow['prizes'],
): readonly PrizeResult[] {
  if (!results || results.length === 0) return NO_RESULTS;
  const order = new Map(prizes.map((prize, index) => [prize._id, index]));
  const position = (result: PrizeResult) => order.get(result.prizeId) ?? prizes.length;
  return [...results].sort(
    (a, b) => (b.voterCount ?? 0) - (a.voterCount ?? 0) || position(a) - position(b),
  );
}

// ─── Status badge styles ──────────────────────────────────────────────────────

const STATUS_STYLES: Record<string, string> = {
  [CycleStatus.DRAFT]: 'bg-muted text-muted-foreground border-border',
  [CycleStatus.ACTIVE]: 'bg-primary/10 text-primary border-primary/20',
  [CycleStatus.BALLOT_OPEN]: 'bg-warning/10 text-warning border-warning/20',
  [CycleStatus.TALLYING]: 'bg-warning/10 text-warning border-warning/20',
  [CycleStatus.COMPLETED]: 'bg-success/10 text-success border-success/20',
  [CycleStatus.EXPIRED]: 'bg-destructive/10 text-destructive border-destructive/20',
  [CycleStatus.ARCHIVED]: 'bg-muted text-muted-foreground border-border',
};

// ─── Simple progress bar (no shadcn Progress in this project) ─────────────────

function ProgressBar({ value, className = '' }: { value: number; className?: string }) {
  const clamped = Math.min(Math.max(value, 0), 100);
  return (
    <div className={`h-2 w-full overflow-hidden rounded-full bg-muted ${className}`}>
      <div
        className='h-full rounded-full bg-primary transition-all duration-300'
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

// ─── Countdown helper ─────────────────────────────────────────────────────────

/**
 * Takes the translator rather than returning English.
 *
 * Module-level and locale-blind, it produced "3d 4h remaining" on every page
 * whatever the language. The unit letters are part of the copy, not formatting,
 * so they belong in the message.
 *
 * Counts down to the close of voting (`ballotClosesAt`, the season's end), or
 * to the season's end before voting opens.
 */
function getCountdown(cycle: VotingCycleRow, t: ReturnType<typeof useTranslations>): string {
  const target = ballotCloseInstant(cycle);
  if (!target) return '';
  const diff = new Date(target).getTime() - Date.now();
  if (diff <= 0) return t('ended');
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const mins = Math.floor((diff % 3_600_000) / 60_000);
  if (days > 0) return t('remainingDays', { days, hours });
  if (hours > 0) return t('remainingHours', { hours, minutes: mins });
  return t('remainingMinutes', { minutes: mins });
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface VotingDashboardProps {
  cycle: VotingCycleRow;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function VotingDashboard({ cycle }: VotingDashboardProps) {
  const t = useTranslations('adminVoting.live');
  const tStatus = useTranslations('adminVoting.status');
  const tToast = useTranslations('adminVoting.toast');
  const failureCopy = useFailureCopy();
  // The cycle table's label, so the two never drift: 'Cycle #{number}'.
  const tTable = useTranslations('adminVoting.table');
  const tVoting = useTranslations('adminVoting');
  const fmt = useFormat();
  const queryClient = useQueryClient();
  const locale = useLocale();

  const isBallotPhase = [
    CycleStatus.BALLOT_OPEN,
    CycleStatus.TALLYING,
    CycleStatus.COMPLETED,
  ].includes(cycle.status as CycleStatus);

  // ─── Stats query (auto-refresh every 60s during BALLOT_OPEN) ───────────────

  const { data: statsRes } = useQuery({
    queryKey: ['admin', 'voting', 'stats', cycle._id],
    queryFn: () => votingAdminService.getCycleStats(cycle._id),
    enabled: isBallotPhase,
    refetchInterval: cycle.status === CycleStatus.BALLOT_OPEN ? 60_000 : false,
  });

  const statsData = statsRes?.data.data;

  // ─── Mutations ────────────────────────────────────────────────────────────

  const tallyMutation = useMutation({
    mutationFn: () => votingAdminService.manualTally(cycle._id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'voting'] });
      toast.success(tToast('tallyComplete'));
    },
    onError: error => toastFailure(failureCopy(error, tToast('error'))),
  });

  const retrySnapshotMutation = useMutation({
    mutationFn: () => votingAdminService.retrySnapshot(cycle._id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'voting'] });
      toast.success(tToast('snapshotRetried'));
    },
    onError: error => toastFailure(failureCopy(error, tToast('error'))),
  });

  // ─── Derived values ───────────────────────────────────────────────────────

  // null when the cycle carries no target — the bar then sits at zero without
  // the label claiming the season has made 0% progress.
  const goalPercent = seasonProgressPercent(cycle.seasonBagProgress, cycle.seasonBagTarget);

  const countdown = getCountdown(cycle, t);

  const sortedResults = rankByVotes(statsData?.results, cycle.prizes);

  const maxVotes = sortedResults[0]?.voterCount ?? 0;

  // The season's first and last day, in Tunis.
  const seasonRange = fmt.seasonRange(cycle.cycleStartDate, cycle.cycleEndDate);
  // The last day votes are taken, in Tunis: the day before `ballotClosesAt`
  // (the season's end when the season carries none), which is excluded.
  const lastDay = fmt.seasonDay(seasonLastInstant(ballotCloseInstant(cycle)));
  /*
   * The close job runs on a schedule, so a season can still read BALLOT_OPEN
   * after the server has started refusing votes. Shown as TALLYING then; the
   * manual tally stays tied to the stored status, which the server checks.
   */
  const ballotClosed =
    cycle.status === CycleStatus.BALLOT_OPEN && hasBallotClosed(cycle, new Date());
  const shownStatus = ballotClosed ? CycleStatus.TALLYING : cycle.status;

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className='space-y-xl'>
      {/* ── Status Header ── */}
      <Card className='border-border/60'>
        <CardHeader className='pb-md'>
          <div className='flex flex-col gap-sm sm:flex-row sm:items-start sm:justify-between'>
            <CardTitle className='text-lg'>{cycle.name}</CardTitle>
            <Badge className={STATUS_STYLES[shownStatus] ?? ''}>
              {tStatus(shownStatus.toLowerCase() as Parameters<typeof tStatus>[0])}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div className='flex flex-wrap gap-lg text-sm text-muted-foreground'>
            {countdown && <span className='font-medium text-foreground'>{countdown}</span>}
            <span>{tTable('cycleNumber', { number: cycle.cycleNumber })}</span>
            <span>
              {t('discountNote', { percent: resolveSeasonDiscountPercent(cycle.discountPercent) })}
            </span>
            {seasonRange && (
              <span>
                {t('season', {
                  range: tVoting('seasonRange', { start: seasonRange.start, end: seasonRange.end }),
                })}
              </span>
            )}
          </div>
          {lastDay && shownStatus === CycleStatus.BALLOT_OPEN && (
            <p className='mt-sm text-sm font-medium text-foreground'>
              {t('votingOpenUntil', { date: lastDay })}
            </p>
          )}
          {lastDay && cycle.status === CycleStatus.ACTIVE && (
            <p className='mt-sm text-sm text-muted-foreground'>
              {t('votingOpensAtGoal', { date: lastDay })}
            </p>
          )}
          <div className='mt-lg border-t border-border/60 pt-md'>
            <AutoNextSeasonSwitch cycle={cycle} variant='full' />
          </div>
        </CardContent>
      </Card>

      {/* ── Community Goal ── */}
      <Card className='border-border/60'>
        <CardHeader className='pb-md'>
          <CardTitle className='text-sm font-semibold'>{t('communityGoal')}</CardTitle>
        </CardHeader>
        <CardContent className='space-y-md'>
          <ProgressBar value={goalPercent ?? 0} />
          <div className='flex items-center justify-between text-sm'>
            <span className='text-muted-foreground'>
              {formatCount(locale, cycle.seasonBagProgress)} /{' '}
              {formatCount(locale, cycle.seasonBagTarget)} {t('bagsSaved')}
            </span>
            <span className='font-semibold tabular-nums'>
              {goalPercent === null ? MISSING_VALUE : `${goalPercent.toFixed(0)}%`}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* ── Snapshot Warning ── */}
      {cycle.status === CycleStatus.BALLOT_OPEN && !ballotClosed && !cycle.snapshotReady && (
        <Card className='border-warning/50 bg-warning/5'>
          <CardContent className='flex items-center justify-between pt-xl pb-xl'>
            <div>
              <p className='text-sm font-medium text-warning'>{t('snapshotNotReady')}</p>
              <p className='text-xs text-muted-foreground mt-xxs'>
                {t('snapshotNotReadyDescription')}
              </p>
            </div>
            <Button
              size='sm'
              variant='outline'
              className='shrink-0 border-warning text-warning hover:bg-warning/10 ms-lg'
              onClick={() => retrySnapshotMutation.mutate()}
              disabled={retrySnapshotMutation.isPending}
            >
              {retrySnapshotMutation.isPending ? t('retrying') : t('retrySnapshot')}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* ── Ballot Results ── */}
      {isBallotPhase && (
        <Card className='border-border/60'>
          <CardHeader className='pb-md'>
            <div className='flex items-center justify-between'>
              <CardTitle className='text-sm font-semibold'>{t('ballotResults')}</CardTitle>
              {statsData && (
                <span className='text-xs text-muted-foreground'>
                  {t('participation', {
                    voters: statsData.totalVoters,
                    eligible: statsData.totalEligible,
                    percent: (statsData.participationRate * 100).toFixed(1),
                  })}
                </span>
              )}
            </div>
          </CardHeader>
          <CardContent className='space-y-lg'>
            {!statsData ? (
              <div className='space-y-md'>
                {[1, 2, 3].map(i => (
                  <div key={i} className='space-y-1.5'>
                    <div className='h-3 w-1/3 rounded bg-muted animate-pulse' />
                    <div className='h-2 w-full rounded-full bg-muted animate-pulse' />
                  </div>
                ))}
              </div>
            ) : sortedResults.length === 0 ? (
              <p className='py-lg text-center text-sm text-muted-foreground'>{t('noVotes')}</p>
            ) : (
              sortedResults.map((result, index) => {
                const pct = maxVotes > 0 ? ((result.voterCount ?? 0) / maxVotes) * 100 : 0;
                const isLeading = index === 0;
                return (
                  <div
                    key={result.prizeId}
                    className={`space-y-1.5 rounded-lg p-md ${isLeading ? 'bg-primary/5 ring-1 ring-primary/20' : ''}`}
                  >
                    <div className='flex items-center justify-between text-sm'>
                      <span className={isLeading ? 'font-semibold text-primary' : 'font-medium'}>
                        {isLeading && (
                          <span className='me-1.5 inline-block rounded-sm bg-primary/10 px-xs py-xxs text-[10px] font-bold uppercase tracking-wide text-primary'>
                            {t('leading')}
                          </span>
                        )}
                        {result.name}
                      </span>
                      <span className='text-xs text-muted-foreground tabular-nums'>
                        {t('resultLine', { votes: result.voterCount ?? 0 })}
                      </span>
                    </div>
                    <ProgressBar value={pct} />
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      )}

      {/* ── Manual Tally Button ── */}
      {cycle.status === CycleStatus.TALLYING && (
        <div className='flex justify-end'>
          <Button
            onClick={() => tallyMutation.mutate()}
            disabled={tallyMutation.isPending}
            className='min-w-36'
          >
            {tallyMutation.isPending ? t('runningTally') : t('runManualTally')}
          </Button>
        </div>
      )}

      {/* ── Winner Panel ── */}
      {cycle.status === CycleStatus.COMPLETED && cycle.winner && (
        <Card className='border-success/50 bg-success/5'>
          <CardHeader className='pb-md'>
            <CardTitle className='text-sm font-semibold text-success'>
              {t('winnerAnnounced')}
            </CardTitle>
          </CardHeader>
          <CardContent className='space-y-xs'>
            <p className='text-xl font-bold'>{cycle.winner.name}</p>
            {/* One person one vote: the voters are the votes. A winner stored
                without the count says nothing rather than "0 votes". */}
            {cycle.winner.voterCount !== undefined && (
              <p className='text-sm text-muted-foreground'>
                {t('winnerStats', { votes: cycle.winner.voterCount })}
              </p>
            )}
            <p className='text-sm text-muted-foreground'>
              {/* `recipientCount` is optional on the row; 0 renders honestly
                  as "top 0 users" rather than crashing the interpolation. */}
              {t('winnerNote', { count: cycle.recipientCount ?? 0 })}
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Expired State ── */}
      {cycle.status === CycleStatus.EXPIRED && (
        <Card className='border-destructive/50 bg-destructive/5'>
          <CardContent className='pt-xl pb-xl'>
            <p className='text-sm font-medium text-destructive'>{t('expired')}</p>
            <p className='text-xs text-muted-foreground mt-xxs'>{t('expiredDescription')}</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
