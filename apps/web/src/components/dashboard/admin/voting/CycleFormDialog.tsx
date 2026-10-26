'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@foodwaste/ui';
import {
  CycleStatus,
  DEFAULT_SEASON_DISCOUNT_PERCENT,
  DEFAULT_SEASON_MINIMUM_BAGS,
  MAX_SEASON_DISCOUNT_PERCENT,
  MIN_SEASON_DISCOUNT_PERCENT,
  resolveSeasonDiscountPercent,
  seasonFieldsLockedIn,
  type SeasonLockableField,
} from '@foodwaste/shared';
import type { VotingCycleRow, CreateCyclePayload, UpdateCyclePayload } from '@/types/voting';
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
  startDate: string;
  endDate: string;
  goalTarget: number;
  minimumBags: number;
  recipientCount: number;
  discountPercent: number;
  prizes: PrizeFormItem[];
}

function toDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  return iso.split('T')[0] ?? '';
}

/** The form for a cycle, or the defaults for a new one. */
function valuesFor(cycle: VotingCycleRow | null): CycleFormValues {
  if (!cycle) {
    return {
      name: '',
      startDate: '',
      endDate: '',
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
    startDate: toDateInput(cycle.cycleStartDate),
    endDate: toDateInput(cycle.cycleEndDate),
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

const toIso = (date: string): string => new Date(date).toISOString();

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
): UpdateCyclePayload {
  const changes: UpdateCyclePayload = {
    ...(values.name !== loaded.name ? { name: values.name } : {}),
    ...(values.startDate !== loaded.startDate ? { cycleStartDate: toIso(values.startDate) } : {}),
    ...(values.endDate !== loaded.endDate ? { cycleEndDate: toIso(values.endDate) } : {}),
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
  const lockNoticeId = useId();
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
  const setField = <K extends keyof CycleFormValues>(key: K, value: CycleFormValues[K]) =>
    setValues(current => ({ ...current, [key]: value }));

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
  }

  // ─── Submit ───────────────────────────────────────────────────────────────

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (editingCycle) {
      const payload = changedFields(loaded, values, locked);
      // Nothing to save: no request, and nothing for the server to refuse.
      if (Object.keys(payload).length === 0) {
        onOpenChange(false);
        return;
      }
      onSubmit({ mode: 'update', cycleId: editingCycle._id, payload });
      return;
    }
    onSubmit({
      mode: 'create',
      payload: {
        name: values.name,
        cycleStartDate: toIso(values.startDate),
        cycleEndDate: toIso(values.endDate),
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

          {/* Dates */}
          <div className='grid grid-cols-2 gap-lg'>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-start-date' className='text-xs font-medium'>
                {t('startDate')} *
              </Label>
              <Input
                id='cycle-start-date'
                type='date'
                value={values.startDate}
                onChange={e => setField('startDate', e.target.value)}
                required
                {...lockProps('cycleStartDate')}
                className='h-8 text-xs'
              />
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='cycle-end-date' className='text-xs font-medium'>
                {t('endDate')} *
              </Label>
              <Input
                id='cycle-end-date'
                type='date'
                value={values.endDate}
                onChange={e => setField('endDate', e.target.value)}
                required
                {...lockProps('cycleEndDate')}
                className='h-8 text-xs'
              />
            </div>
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
            <Button type='submit' disabled={isSubmitting} className='px-lg text-xs'>
              {isSubmitting ? t('saving') : isEdit ? t('update') : t('create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
