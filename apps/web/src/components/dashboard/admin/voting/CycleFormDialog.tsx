'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Label } from '@foodwaste/ui';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  CycleStatus,
  DEFAULT_SEASON_DISCOUNT_PERCENT,
  DEFAULT_SEASON_MINIMUM_BAGS,
  MAX_SEASON_DISCOUNT_PERCENT,
  MIN_SEASON_DISCOUNT_PERCENT,
  isHalfYearSeason,
  resolveSeasonDiscountPercent,
  seasonFieldsLockedIn,
  upcomingHalfYears,
  type HalfYear,
  type SeasonLockableField,
} from '@foodwaste/shared';
import { Switch } from '@/components/ui/switch';
import { useFormat } from '@/lib/use-format';
import {
  isAutoNextSeason,
  type VotingCycleRow,
  type CreateCyclePayload,
  type UpdateCyclePayload,
} from '@/types/voting';
import { PrizeBuilder, DEFAULT_PRIZES, type PrizeFormItem } from './PrizeBuilder';

// ─── Form defaults ────────────────────────────────────────────────────────────
// Shared by a brand-new cycle and by an older one that predates the field, so
// both land the admin on an editable number rather than an empty input.

const DEFAULT_GOAL_TARGET = 30000;
const DEFAULT_RECIPIENT_COUNT = 5;

// ─── Locks ────────────────────────────────────────────────────────────────────

type CycleField = keyof UpdateCyclePayload;

/**
 * The fields the server refuses to change for a cycle in each status
 * (`FIELD_LOCKED_AFTER_ACTIVATION`). The table is `seasonFieldsLockedIn` in
 * `@foodwaste/shared`, which `VotingService.updateCycle` reads too, so the form
 * can never disable a field the server accepts or send one it refuses. The
 * shared lists are frozen singletons, so each status builds its Set once.
 */
const LOCK_SETS = new Map<readonly SeasonLockableField[], ReadonlySet<CycleField>>();

function lockedFields(cycle: VotingCycleRow | null): ReadonlySet<CycleField> {
  const list = seasonFieldsLockedIn(cycle ? cycle.status : null);
  let set = LOCK_SETS.get(list);
  if (!set) {
    set = new Set<CycleField>(list);
    LOCK_SETS.set(list, set);
  }
  return set;
}

// ─── Half-years ───────────────────────────────────────────────────────────────

/**
 * A season is one fixed half-year, 1 January - 30 June or 1 July -
 * 31 December, from midnight to midnight in Tunis; the server refuses any
 * other dates (`VOTING_SEASON_NOT_HALF_YEAR`) and a half-year already over
 * (`VOTING_SEASON_STARTS_IN_PAST`). The admin picks the current half-year or
 * one of the next few, all from the shared calendar.
 */
const HALF_YEAR_CHOICES = 4;

interface HalfYearChoice {
  /** The half-year's start as an ISO instant: the select's value. */
  key: string;
  halfYear: HalfYear;
  /** The half-year running now. */
  current: boolean;
}

/** The season's own dates when they are one half-year; null for a season stored before. */
function storedHalfYear(cycle: VotingCycleRow): HalfYear | null {
  const start = new Date(cycle.cycleStartDate);
  const end = new Date(cycle.cycleEndDate);
  return isHalfYearSeason(start, end) ? { start, end } : null;
}

/**
 * What the picker offers: the current half-year and the next ones, plus the
 * season's own half-year when it is not among them (a closed season, or a
 * draft dated further ahead), in date order.
 */
function halfYearChoices(now: Date, cycle: VotingCycleRow | null): HalfYearChoice[] {
  const choices = upcomingHalfYears(now, HALF_YEAR_CHOICES).map((halfYear, index) => ({
    key: halfYear.start.toISOString(),
    halfYear,
    current: index === 0,
  }));
  const own = cycle ? storedHalfYear(cycle) : null;
  if (own && !choices.some(choice => choice.key === own.start.toISOString())) {
    choices.push({ key: own.start.toISOString(), halfYear: own, current: false });
    choices.sort((a, b) => a.halfYear.start.getTime() - b.halfYear.start.getTime());
  }
  return choices;
}

/** The dates a picked half-year sends, or null for no pick. */
function halfYearDates(
  choices: readonly HalfYearChoice[],
  key: string,
): { cycleStartDate: string; cycleEndDate: string } | null {
  const choice = key === '' ? undefined : choices.find(c => c.key === key);
  if (!choice) return null;
  return {
    cycleStartDate: choice.halfYear.start.toISOString(),
    cycleEndDate: choice.halfYear.end.toISOString(),
  };
}

// ─── Submission ───────────────────────────────────────────────────────────────

/**
 * What the dialog hands its page. An edit carries the cycle it was opened on,
 * so the request cannot go to a different cycle than the form showed.
 */
export type CycleFormSubmission =
  | { mode: 'create'; payload: CreateCyclePayload }
  | { mode: 'update'; cycleId: string; payload: UpdateCyclePayload };

// ─── Props ────────────────────────────────────────────────────────────────────

interface CycleFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingCycle: VotingCycleRow | null;
  onSubmit: (submission: CycleFormSubmission) => void;
  isSubmitting: boolean;
}

// ─── Form values ──────────────────────────────────────────────────────────────

interface CycleFormValues {
  name: string;
  /**
   * The picked half-year (`HalfYearChoice.key`), or '' for none: a new season
   * not dated yet, or a season stored before half-years kept on its own dates.
   */
  halfYear: string;
  autoNextSeason: boolean;
  goalTarget: number;
  minimumBags: number;
  recipientCount: number;
  discountPercent: number;
  prizes: PrizeFormItem[];
}

/** The form for a cycle, or the defaults for a new one. */
function valuesFor(cycle: VotingCycleRow | null): CycleFormValues {
  if (!cycle) {
    return {
      name: '',
      halfYear: '',
      // A new season starts the next one by itself unless the admin says not to.
      autoNextSeason: true,
      goalTarget: DEFAULT_GOAL_TARGET,
      // The bar the server stores when none is sent (owner, 2026-10-26).
      minimumBags: DEFAULT_SEASON_MINIMUM_BAGS,
      recipientCount: DEFAULT_RECIPIENT_COUNT,
      discountPercent: DEFAULT_SEASON_DISCOUNT_PERCENT,
      prizes: DEFAULT_PRIZES,
    };
  }
  return {
    name: cycle.name,
    // A season stored before half-years keeps its dates until one is picked.
    halfYear: storedHalfYear(cycle)?.start.toISOString() ?? '',
    autoNextSeason: isAutoNextSeason(cycle),
    // A legacy cycle can be missing these entirely, and the number inputs
    // below cannot hold `undefined` - they would flip to uncontrolled and warn.
    // Falling back to the same defaults a new cycle starts from keeps the form
    // editable, and the admin sees a value they can correct.
    goalTarget: cycle.seasonBagTarget ?? DEFAULT_GOAL_TARGET,
    minimumBags: cycle.minimumBags ?? DEFAULT_SEASON_MINIMUM_BAGS,
    recipientCount: cycle.recipientCount ?? DEFAULT_RECIPIENT_COUNT,
    // Absent from an API older than the field: the season runs at 10.
    discountPercent: resolveSeasonDiscountPercent(cycle.discountPercent),
    // The translations travel with the prize, or saving a draft would drop them.
    prizes: cycle.prizes.map(p => ({
      name: p.name,
      ...(p.nameI18n ? { nameI18n: p.nameI18n } : {}),
      description: p.description,
      ...(p.descriptionI18n ? { descriptionI18n: p.descriptionI18n } : {}),
      // '' rather than absent: the image input stays controlled (no URL is
      // sent for it, see toPayloadPrizes).
      imageUrl: p.imageUrl ?? '',
      category: p.category,
      value: p.value,
    })),
  };
}

/** Prizes as the API takes them: no empty image URL, no cleared translation. */
function toPayloadPrizes(prizes: readonly PrizeFormItem[]): CreateCyclePayload['prizes'] {
  return prizes.map(({ imageUrl, nameI18n, descriptionI18n, ...rest }) => ({
    ...rest,
    ...(nameI18n ? { nameI18n } : {}),
    ...(descriptionI18n ? { descriptionI18n } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  }));
}

/**
 * Only what the admin changed, and never a field the cycle's status locks.
 *
 * Sending the whole form made every edit of an ACTIVE season carry its locked
 * prizes, goal, threshold and start date, which the server refuses outright,
 * so nothing on a running season could change. The discount in particular is
 * sent only when changed: the server refuses a change once the season has a
 * discount claim, and an API older than the field refuses the field itself.
 */
function changedFields(
  loaded: CycleFormValues,
  values: CycleFormValues,
  locked: ReadonlySet<CycleField>,
  choices: readonly HalfYearChoice[],
): UpdateCyclePayload {
  // No pick (a season kept on its stored dates) sends no dates: the server
  // checks only dates that change, so it keeps them. A half-year moves both
  // dates together, so it is sent whole or not at all: an ACTIVE season locks
  // only the start, and its end alone would no longer be a half-year.
  const datesOpen = !locked.has('cycleStartDate') && !locked.has('cycleEndDate');
  const dates =
    datesOpen && values.halfYear !== loaded.halfYear
      ? halfYearDates(choices, values.halfYear)
      : null;
  const changes: UpdateCyclePayload = {
    ...(values.name !== loaded.name ? { name: values.name } : {}),
    ...(dates ?? {}),
    // Never locked: auto mode changes in every status.
    ...(values.autoNextSeason !== loaded.autoNextSeason
      ? { autoNextSeason: values.autoNextSeason }
      : {}),
    ...(values.goalTarget !== loaded.goalTarget ? { seasonBagTarget: values.goalTarget } : {}),
    ...(values.minimumBags !== loaded.minimumBags ? { minimumBags: values.minimumBags } : {}),
    ...(values.recipientCount !== loaded.recipientCount
      ? { recipientCount: values.recipientCount }
      : {}),
    ...(values.discountPercent !== loaded.discountPercent
      ? { discountPercent: values.discountPercent }
      : {}),
  };
  const prizes = toPayloadPrizes(values.prizes);
  if (JSON.stringify(prizes) !== JSON.stringify(toPayloadPrizes(loaded.prizes))) {
    changes.prizes = prizes;
  }
  for (const field of locked) {
    delete changes[field];
  }
  return changes;
}

// ─── Component ───────────────────────────────────────────────────────────────

export function CycleFormDialog({
  open,
  onOpenChange,
  editingCycle,
  onSubmit,
  isSubmitting,
}: CycleFormDialogProps) {
  const t = useTranslations('adminVoting.form');
  const tStatus = useTranslations('adminVoting.status');
  const tVoting = useTranslations('adminVoting');
  const fmt = useFormat();
  const lockNoticeId = useId();
  const halfYearHelpId = useId();
  const autoLabelId = useId();
  const autoHelpId = useId();
  const isEdit = !!editingCycle;
  const locked = lockedFields(editingCycle);
  const isLocked = (field: CycleField) => locked.has(field);
  // Each disabled input points at the notice that says why it is disabled.
  const lockProps = (field: CycleField) =>
    isLocked(field) ? { disabled: true, 'aria-describedby': lockNoticeId } : {};

  // ─── Form state ───────────────────────────────────────────────────────────

  /*
   * `loaded` is what the form opened with, so an edit sends only what moved.
   * Both start from the props, so a dialog mounted already open shows its
   * cycle rather than the defaults.
   */
  const [loaded, setLoaded] = useState<CycleFormValues>(() => valuesFor(editingCycle));
  const [values, setValues] = useState<CycleFormValues>(loaded);
  // Read when the dialog opens, and kept while it stays open, so the list does
  // not change under the admin's pick.
  const [choices, setChoices] = useState(() => halfYearChoices(new Date(), editingCycle));
  const setField = <K extends keyof CycleFormValues>(key: K, value: CycleFormValues[K]) =>
    setValues(current => ({ ...current, [key]: value }));
  // A prize picture still uploading: saving now would store the prize without it.
  const [uploadingImage, setUploadingImage] = useState(false);

  /*
   * Load the cycle being edited, or clear the form for a new one.
   *
   * Adjusted during render on a change of cycle or open state: React re-runs
   * with the right values before committing, so the previous cycle is never
   * shown for a frame in the dialog for a different one.
   */
  const [lastSync, setLastSync] = useState({ editingCycle, open });
  if (lastSync.editingCycle !== editingCycle || lastSync.open !== open) {
    setLastSync({ editingCycle, open });
    const next = valuesFor(editingCycle);
    setLoaded(next);
    setValues(next);
    setChoices(halfYearChoices(new Date(), editingCycle));
    setUploadingImage(false);
  }

  /** `1 Jan - 30 Jun 2027`, the first and last day in Tunis. */
  const rangeLabel = (start: Date | string, end: Date | string): string => {
    const range = fmt.seasonRange(start, end);
    return range ? tVoting('seasonRange', { start: range.start, end: range.end }) : '';
  };
  // A half-year moves both dates, so the picker is fixed once either is.
  const datesLocked = isLocked('cycleStartDate') || isLocked('cycleEndDate');
  const keepsStoredDates = editingCycle !== null && loaded.halfYear === '';

  // ─── Submit ───────────────────────────────────────────────────────────────

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (uploadingImage) return;
    if (editingCycle) {
      const payload = changedFields(loaded, values, locked, choices);
      // Nothing to save: no request, and nothing for the server to refuse.
      if (Object.keys(payload).length === 0) {
        onOpenChange(false);
        return;
      }
      onSubmit({ mode: 'update', cycleId: editingCycle._id, payload });
      return;
    }
    const dates = halfYearDates(choices, values.halfYear);
    // The select is required, so the browser stops a submit with no pick.
    if (!dates) return;
    onSubmit({
      mode: 'create',
      payload: {
        name: values.name,
        ...dates,
        // Left out, the server starts the season with auto mode on.
        ...(values.autoNextSeason ? {} : { autoNextSeason: false }),
        seasonBagTarget: values.goalTarget,
        minimumBags: values.minimumBags,
        recipientCount: values.recipientCount,
        // Left out, the server defaults it to 10.
        ...(values.discountPercent !== loaded.discountPercent
          ? { discountPercent: values.discountPercent }
          : {}),
        prizes: toPayloadPrizes(values.prizes),
      },
    });
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-2xl max-h-[85vh] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>{isEdit ? t('editTitle') : t('createTitle')}</DialogTitle>
        </DialogHeader>

        {editingCycle && locked.size > 0 && (
          <p
            id={lockNoticeId}
            className='rounded-lg border border-warning/30 bg-warning/10 px-md py-sm text-xs text-warning'
          >
            {/* The status was interpolated raw, so a French page read
                "This cycle is BALLOT_OPEN". */}
            {t(
              editingCycle.status === CycleStatus.ACTIVE
                ? 'lockedNoticeActive'
                : 'lockedNoticeClosed',
              {
                status: tStatus(editingCycle.status.toLowerCase() as Parameters<typeof tStatus>[0]),
              },
            )}
          </p>
        )}

        <form onSubmit={handleSubmit} className='space-y-lg'>
          {/* Name */}
          <div className='space-y-1.5'>
            <Label className='text-xs font-medium'>{t('name')} *</Label>
            <Input
              value={values.name}
              onChange={e => setField('name', e.target.value)}
              placeholder={t('namePlaceholder')}
              required
              className='h-8 text-xs'
            />
          </div>

          {/* Season: one half-year */}
          <div className='space-y-1.5'>
            <Label htmlFor='cycle-half-year' className='text-xs font-medium'>
              {t('halfYear')} *
            </Label>
            <select
              id='cycle-half-year'
              value={values.halfYear}
              onChange={e => setField('halfYear', e.target.value)}
              required={!keepsStoredDates}
              disabled={datesLocked}
              aria-describedby={datesLocked ? `${lockNoticeId} ${halfYearHelpId}` : halfYearHelpId}
              className='h-8 w-full rounded-md border border-input bg-background px-sm text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
            >
              {keepsStoredDates ? (
                <option value=''>
                  {t('keepStoredDates', {
                    range: rangeLabel(editingCycle.cycleStartDate, editingCycle.cycleEndDate),
                  })}
                </option>
              ) : (
                <option value='' disabled>
                  {t('halfYearPlaceholder')}
                </option>
              )}
              {choices.map(choice => {
                const range = rangeLabel(choice.halfYear.start, choice.halfYear.end);
                return (
                  <option key={choice.key} value={choice.key}>
                    {choice.current ? t('halfYearCurrent', { range }) : range}
                  </option>
                );
              })}
            </select>
            <p id={halfYearHelpId} className='text-[10px] text-muted-foreground'>
              {keepsStoredDates ? t('storedDatesHelp') : t('halfYearHelp')}
            </p>
          </div>

          {/* Auto mode: never locked */}
          <div className='flex items-start justify-between gap-lg rounded-lg border border-border/60 p-md'>
            <div>
              <p id={autoLabelId} className='text-xs font-medium'>
                {t('autoNextSeason')}
              </p>
              <p id={autoHelpId} className='mt-xxs text-[10px] text-muted-foreground'>
                {t('autoNextSeasonHelp')}
              </p>
            </div>
            <Switch
              checked={values.autoNextSeason}
              onCheckedChange={on => setField('autoNextSeason', on)}
              aria-labelledby={autoLabelId}
              aria-describedby={autoHelpId}
            />
          </div>

          {/* Numeric fields */}
          <div className='grid grid-cols-2 gap-lg sm:grid-cols-4'>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-goal-target' className='text-xs font-medium'>
                {t('communityGoal')} *
              </Label>
              <Input
                id='cycle-goal-target'
                type='number'
                value={values.goalTarget}
                onChange={e => setField('goalTarget', Number(e.target.value))}
                min={1}
                required
                {...lockProps('seasonBagTarget')}
                className='h-8 text-xs'
              />
              <p className='text-[10px] text-muted-foreground'>{t('communityGoalHelp')}</p>
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-minimum-bags' className='text-xs font-medium'>
                {t('minBags')} *
              </Label>
              <Input
                id='cycle-minimum-bags'
                type='number'
                value={values.minimumBags}
                onChange={e => setField('minimumBags', Number(e.target.value))}
                min={1}
                max={500}
                required
                {...lockProps('minimumBags')}
                className='h-8 text-xs'
              />
              <p className='text-[10px] text-muted-foreground'>{t('minBagsHelp')}</p>
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-recipient-count' className='text-xs font-medium'>
                {t('recipients')} *
              </Label>
              <Input
                id='cycle-recipient-count'
                type='number'
                value={values.recipientCount}
                onChange={e => setField('recipientCount', Number(e.target.value))}
                min={1}
                max={50}
                required
                {...lockProps('recipientCount')}
                className='h-8 text-xs'
              />
              <p className='text-[10px] text-muted-foreground'>{t('recipientsHelp')}</p>
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-discount-percent' className='text-xs font-medium'>
                {t('discountPercent')} *
              </Label>
              <Input
                id='cycle-discount-percent'
                type='number'
                inputMode='numeric'
                value={values.discountPercent}
                onChange={e => setField('discountPercent', Number(e.target.value))}
                min={MIN_SEASON_DISCOUNT_PERCENT}
                max={MAX_SEASON_DISCOUNT_PERCENT}
                step={1}
                required
                className='h-8 text-xs'
              />
              <p className='text-[10px] text-muted-foreground'>{t('discountPercentHelp')}</p>
            </div>
          </div>

          {/* Prize builder */}
          <PrizeBuilder
            prizes={values.prizes}
            onChange={prizes => setField('prizes', prizes)}
            onUploadingChange={setUploadingImage}
            disabled={isLocked('prizes')}
          />

          {/* Footer */}
          <div className='flex justify-end gap-sm pt-sm border-t border-border/60'>
            <Button
              type='button'
              variant='outline'
              onClick={() => onOpenChange(false)}
              className='h-8 px-lg text-xs'
            >
              {t('cancel')}
            </Button>
            <Button
              type='submit'
              disabled={isSubmitting || uploadingImage}
              className='px-lg text-xs'
            >
              {isSubmitting ? t('saving') : isEdit ? t('update') : t('create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
