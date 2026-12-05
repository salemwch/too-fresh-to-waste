'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Switch } from '@/components/ui/switch';
import { votingAdminService } from '@/services/voting.service';
import { toastFailure } from '@/lib/failure-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { isAutoNextSeason, type VotingCycleRow } from '@/types/voting';

/** Every cached cycle list: the voting page's pages and the live dashboard's. */
const CYCLE_LISTS = ['admin', 'voting', 'cycles'] as const;
const VOTING = ['admin', 'voting'] as const;

type CycleListResponse = Awaited<ReturnType<typeof votingAdminService.listCycles>>;

/** Writes the saved switch into every cached list that holds the season. */
function writeSaved(queryClient: QueryClient, cycleId: string, on: boolean): void {
  queryClient.setQueriesData<CycleListResponse>({ queryKey: CYCLE_LISTS }, response => {
    const rows = response?.data?.data;
    if (!response || !Array.isArray(rows) || !rows.some(row => row._id === cycleId)) {
      return response;
    }
    return {
      ...response,
      data: {
        ...response.data,
        data: rows.map(row => (row._id === cycleId ? { ...row, autoNextSeason: on } : row)),
      },
    };
  });
}

interface AutoNextSeasonSwitchProps {
  cycle: VotingCycleRow;
  /**
   * `full` shows the label and what the switch does (the live dashboard);
   * `compact` is the switch alone, named for its season for a screen reader
   * (a table row, under the column's own heading).
   */
  variant: 'full' | 'compact';
}

/**
 * Auto mode on one season: on, the next half-year season starts by itself
 * when this one ends, as a copy of it. Never locked, so it can be switched in
 * every status. Only the latest season that is not a draft decides, and only
 * while no season is live: turning it back on for that season, once closed,
 * starts the next one; on an older closed season it starts nothing.
 *
 * The switch answers at once: while the save runs it shows the answer asked
 * for and ignores another tap; a refused save puts back what the server still
 * holds and says so in the page's language. The cached lists are written only
 * once the server has the answer, so there is nothing to roll back.
 */
export function AutoNextSeasonSwitch({ cycle, variant }: AutoNextSeasonSwitchProps) {
  const t = useTranslations('adminVoting.autoMode');
  const failureCopy = useFailureCopy();
  const queryClient = useQueryClient();
  const labelId = useId();
  const hintId = useId();

  const mutation = useMutation({
    mutationFn: (on: boolean) => votingAdminService.updateCycle(cycle._id, { autoNextSeason: on }),
    onSuccess: (_response, on) => {
      writeSaved(queryClient, cycle._id, on);
      void queryClient.invalidateQueries({ queryKey: VOTING });
    },
    onError: error => {
      toastFailure(failureCopy(error, t('saveError')));
      void queryClient.invalidateQueries({ queryKey: VOTING });
    },
  });

  const checked = mutation.isPending ? mutation.variables : isAutoNextSeason(cycle);
  const toggle = (on: boolean) => mutation.mutate(on);

  if (variant === 'compact') {
    return (
      <>
        <span id={labelId} className='sr-only'>
          {t('labelFor', { name: cycle.name })}
        </span>
        <Switch
          checked={checked}
          onCheckedChange={toggle}
          aria-labelledby={labelId}
          disabled={mutation.isPending}
        />
      </>
    );
  }

  return (
    <div className='flex items-start justify-between gap-lg'>
      <div>
        <p id={labelId} className='text-sm font-medium text-foreground'>
          {t('label')}
        </p>
        <p id={hintId} className='mt-xxs text-xs text-muted-foreground'>
          {t('hint')}
        </p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={toggle}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        disabled={mutation.isPending}
      />
    </div>
  );
}
