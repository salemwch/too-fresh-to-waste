'use client';

import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { History, Loader2, PenLine } from 'lucide-react';
import {
  ENGINE_NUMERIC_SETTING_BOUNDS,
  ENGINE_NUMERIC_SETTINGS,
  ENGINE_QUIET_HOURS_BOUNDS,
  type EngineNumericSetting,
} from '@foodwaste/shared';
import { Button, Card, CardContent, Input, Label } from '@foodwaste/ui';

import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { Switch } from '@/components/ui/switch';
import {
  useEngineCopy,
  useEngineSettings,
  useSaveEngineSettings,
} from '@/hooks/use-notification-engine';
import { actionErrorToast } from '@/lib/action-error-toast';
import {
  apiFieldErrors,
  changedSlotCount,
  isStaleVersion,
  priceReducedOn,
  readCopy,
  sameSettings,
  settingsProblems,
  type SettingsProblem,
} from '@/lib/notification-engine';
import { toastRefusalNotice } from '@/lib/failure-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';
import type { EngineSettings } from '@/types/notification-engine';

import { EngineHistorySheet } from './engine-history-sheet';
import { EngineRulesSkeleton } from './engine-tab-skeletons';
import { EngineWordingDialog, type WordingSaved } from './engine-wording-dialog';

const saveError = actionErrorToast('engine-settings-save');

type FieldGroup = 'limits' | 'waves';

/**
 * The card each numeric setting sits on. A `Record` over the shared table, so a
 * setting added there fails type-check until it has a card here; the fields are
 * then read from the table itself, in its order.
 */
const FIELD_GROUP: Record<EngineNumericSetting, FieldGroup> = {
  maxPromotionalPerDay: 'limits',
  scarcityMaxLeft: 'limits',
  minMinutesBeforePickupEnds: 'limits',
  peoplePerBag: 'waves',
  waveIntervalMinutes: 'waves',
  maxWaves: 'waves',
  settleMinutes: 'waves',
};
const FIELD_GROUPS: readonly (readonly [FieldGroup, readonly EngineNumericSetting[]])[] =
  Object.freeze(
    (['limits', 'waves'] as const).map(
      group =>
        [group, ENGINE_NUMERIC_SETTINGS.filter(field => FIELD_GROUP[field] === group)] as const,
    ),
  );

/** A draft and the version it was started from: the save's `baseVersion`, so a newer save in between is a 409. */
interface Draft {
  base: number;
  settings: EngineSettings;
}

function NumberField({
  field,
  value,
  problem,
  disabled,
  onChange,
  onBlur,
}: {
  field: EngineNumericSetting;
  value: number;
  problem: SettingsProblem | undefined;
  disabled: boolean;
  onChange: (field: EngineNumericSetting, value: number) => void;
  onBlur: (field: EngineNumericSetting) => void;
}) {
  const t = useTranslations('adminNotifications.engine.rules');
  const id = useId();
  const { min, max } = ENGINE_NUMERIC_SETTING_BOUNDS[field];
  return (
    <div className='flex items-start justify-between gap-lg border-t border-border/40 py-sm first:border-t-0'>
      <div className='min-w-0'>
        <Label htmlFor={id} className='text-sm font-medium'>
          {t(`fields.${field}.label`)}
        </Label>
        <p id={`${id}-hint`} className='text-xs text-muted-foreground'>
          {t(`fields.${field}.hint`, { min, max })}
        </p>
        <p id={`${id}-error`} className='min-h-4 text-xs text-error' role='alert'>
          {problem ? t('errors.range', { min, max }) : ''}
        </p>
      </div>
      <Input
        id={id}
        type='number'
        inputMode='numeric'
        min={min}
        max={max}
        step={1}
        value={Number.isNaN(value) ? '' : value}
        onChange={e => onChange(field, e.target.value === '' ? NaN : Number(e.target.value))}
        onBlur={() => onBlur(field)}
        aria-describedby={`${id}-hint ${id}-error`}
        aria-invalid={problem !== undefined}
        disabled={disabled}
        className='w-24 shrink-0 text-end tabular-nums'
      />
    </div>
  );
}

interface EngineRulesTabProps {
  /**
   * False while another tab of the page is shown (Rules stays mounted to keep
   * its draft). The wording dialog and the history sheet are portals, so the
   * hidden wrapper does not hide them: they close instead.
   */
  active?: boolean;
}

/** The engine's rules: the switch, quiet hours, limits and waves, the wording, versions. */
export function EngineRulesTab({ active = true }: EngineRulesTabProps) {
  const t = useTranslations('adminNotifications.engine.rules');
  const fmt = useFormat();
  const ids = {
    sending: useId(),
    priceReduced: useId(),
    priceReducedTitle: useId(),
    quietStart: useId(),
    quietEnd: useId(),
    reason: useId(),
  };

  const settings = useEngineSettings();
  const copy = useEngineCopy(true);
  const save = useSaveEngineSettings();
  const failureCopy = useFailureCopy();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [quietServerError, setQuietServerError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [wordingOpen, setWordingOpen] = useState(false);
  // The history sheet portals out of the hidden tab, so it closes with it. The
  // wording dialog is told instead: a dirty one asks before it goes (§15.6).
  if (!active && historyOpen) setHistoryOpen(false);

  const saved = settings.data;
  const current = draft?.settings ?? saved?.settings ?? null;
  const dirty =
    draft !== null && saved !== undefined && !sameSettings(draft.settings, saved.settings);
  const locked = save.isPending;
  const problems = useMemo(() => (current ? settingsProblems(current) : []), [current]);
  const changedSlots = useMemo(
    () =>
      copy.data
        ? changedSlotCount(readCopy(copy.data.override), readCopy(copy.data.defaults))
        : null,
    [copy.data],
  );

  if (settings.isPending) return <EngineRulesSkeleton />;
  // The block only when there is nothing to show; a failed refresh keeps the form (below).
  if (!saved || !current) {
    const { message, reference } = failureCopy(settings.error, t('loadError.description'));
    return (
      <AdminErrorState
        variant='block'
        title={t('loadError.title')}
        description={message}
        reference={reference}
        retryLabel={t('loadError.retry')}
        onRetry={() => void settings.refetch()}
      />
    );
  }

  const shown = (field: string) =>
    attempted || touched.has(field) ? problems.find(p => p.field === field) : undefined;
  const touch = (field: string) => setTouched(prev => new Set(prev).add(field));
  const edit = (next: EngineSettings) => {
    setQuietServerError(null);
    setDraft(prev => ({ base: prev?.base ?? saved.version, settings: next }));
  };
  const setNumber = (field: EngineNumericSetting, value: number) =>
    edit({ ...current, [field]: value });
  const quietProblem = shown('quietHours');
  const quietMessage =
    quietProblem?.kind === 'quietRange'
      ? t('errors.quietRange', ENGINE_QUIET_HOURS_BOUNDS)
      : quietProblem?.kind === 'quietShort'
        ? t('errors.quietShort', { hours: ENGINE_QUIET_HOURS_BOUNDS.minMinutes / 60 })
        : quietServerError;

  /**
   * This admin's wording save moved the shared version counter by one, with
   * the settings unchanged: a draft made on the version that save was based on
   * moves onto the one it created. Any other base means a colleague saved in
   * between, and the draft's own save must meet the 409.
   */
  const onWordingSaved = ({ version, baseVersion }: WordingSaved) =>
    setDraft(prev =>
      prev !== null && prev.base === baseVersion ? { ...prev, base: version } : prev,
    );

  const reset = () => {
    setDraft(null);
    setReason('');
    setTouched(new Set());
    setAttempted(false);
    setQuietServerError(null);
  };

  const onSave = () => {
    setAttempted(true);
    if (!draft || !dirty || problems.length > 0 || reason.trim() === '') return;
    save.mutate(
      { baseVersion: draft.base, reason: reason.trim(), settings: draft.settings },
      {
        onSuccess: result => {
          saveError.clear();
          reset();
          toast.success(t('saved', { version: result.version }));
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('saveFailed'));
          if (isStaleVersion(error)) {
            saveError.clear();
            reset();
            // The page's own words for a newer version; the reference still goes with them.
            toastRefusalNotice(t('staleVersion'), reference);
            return;
          }
          const quiet = apiFieldErrors(error)['settings.quietHours'];
          if (quiet) {
            setQuietServerError(quiet);
            return;
          }
          saveError.show(message, reference);
        },
      },
    );
  };

  const savedAt = fmt.dateTime(saved.createdAt);
  const inForce =
    saved.version === 0
      ? t('save.currentDefaults')
      : savedAt
        ? t('save.current', { version: saved.version, date: savedAt })
        : t('save.currentNoDate', { version: saved.version });
  const reasonMissing = attempted && dirty && reason.trim() === '';

  return (
    <div className='space-y-xl'>
      <UnsavedChangesGuard when={dirty} what={t('unsavedWhat')} />
      {settings.isError && (
        <AdminErrorState
          title={t('refreshError.title')}
          description={t('refreshError.description')}
          reference={failureCopy(settings.error, t('refreshError.description')).reference}
          retryLabel={t('loadError.retry')}
          onRetry={() => void settings.refetch()}
        />
      )}
      <div className='grid grid-cols-1 gap-xl lg:grid-cols-2'>
        <Card className='border-border/60'>
          <CardContent className='p-xl'>
            <h3 className='text-sm font-semibold'>{t('favoriteBack.title')}</h3>
            <p className='mb-md text-xs text-muted-foreground'>{t('favoriteBack.subtitle')}</p>
            <div className='flex items-start justify-between gap-lg py-sm'>
              <div>
                <p id={ids.sending} className='text-sm font-medium'>
                  {t('favoriteBack.sending')}
                </p>
                <p id={`${ids.sending}-hint`} className='text-xs text-muted-foreground'>
                  {t('favoriteBack.sendingHint')}
                </p>
              </div>
              <Switch
                checked={current.types.favorite_back.enabled}
                onCheckedChange={enabled =>
                  edit({ ...current, types: { ...current.types, favorite_back: { enabled } } })
                }
                aria-labelledby={ids.sending}
                aria-describedby={`${ids.sending}-hint`}
                disabled={locked}
              />
            </div>
            <div className='flex items-start justify-between gap-lg border-t border-border/40 py-sm'>
              <div>
                <p className='text-sm font-medium'>{t('favoriteBack.wording')}</p>
                <p className='text-xs text-muted-foreground'>
                  {changedSlots === null
                    ? t('favoriteBack.wordingUnknown')
                    : t('favoriteBack.wordingChanged', { count: changedSlots })}
                </p>
              </div>
              <Button
                variant='outline'
                size='sm'
                className='text-xs'
                onClick={() => setWordingOpen(true)}
              >
                <PenLine className='me-1.5 size-3.5' aria-hidden='true' />
                {t('favoriteBack.editWording')}
              </Button>
            </div>
            <div className='border-t border-border/40 pt-md'>
              <h3 id={ids.priceReducedTitle} className='text-sm font-semibold'>
                {t('priceReduced.title')}
              </h3>
              <p className='mb-md text-xs text-muted-foreground'>{t('priceReduced.subtitle')}</p>
              <div className='flex items-start justify-between gap-lg py-sm'>
                <div>
                  <p id={ids.priceReduced} className='text-sm font-medium'>
                    {t('priceReduced.sending')}
                  </p>
                  <p id={`${ids.priceReduced}-hint`} className='text-xs text-muted-foreground'>
                    {t('priceReduced.sendingHint')}
                  </p>
                </div>
                <Switch
                  checked={priceReducedOn(current)}
                  onCheckedChange={enabled =>
                    edit({ ...current, types: { ...current.types, price_reduced: { enabled } } })
                  }
                  aria-labelledby={`${ids.priceReducedTitle} ${ids.priceReduced}`}
                  aria-describedby={`${ids.priceReduced}-hint`}
                  disabled={locked}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className='border-border/60'>
          <CardContent className='p-xl'>
            <h3 className='text-sm font-semibold'>{t('quiet.title')}</h3>
            <p className='mb-md text-xs text-muted-foreground'>{t('quiet.subtitle')}</p>
            <div className='grid grid-cols-2 gap-md'>
              {(['start', 'end'] as const).map(end => {
                const id = end === 'start' ? ids.quietStart : ids.quietEnd;
                return (
                  <div key={end} className='space-y-xs'>
                    <Label htmlFor={id} className='text-sm font-medium'>
                      {t(`quiet.${end}`)}
                    </Label>
                    <Input
                      id={id}
                      type='time'
                      step={60}
                      value={current.quietHours[end]}
                      onChange={e =>
                        edit({
                          ...current,
                          quietHours: { ...current.quietHours, [end]: e.target.value },
                        })
                      }
                      onBlur={() => touch('quietHours')}
                      disabled={locked}
                      aria-describedby={`${ids.quietStart}-quiet-hint ${ids.quietStart}-quiet-error`}
                      aria-invalid={quietMessage !== null && quietMessage !== undefined}
                      className='tabular-nums'
                    />
                  </div>
                );
              })}
            </div>
            <p id={`${ids.quietStart}-quiet-hint`} className='mt-sm text-xs text-muted-foreground'>
              {t('quiet.hint', {
                ...ENGINE_QUIET_HOURS_BOUNDS,
                hours: ENGINE_QUIET_HOURS_BOUNDS.minMinutes / 60,
              })}
            </p>
            <p
              id={`${ids.quietStart}-quiet-error`}
              className='min-h-4 text-xs text-error'
              role='alert'
            >
              {quietMessage ?? ''}
            </p>
          </CardContent>
        </Card>

        {FIELD_GROUPS.map(([group, fields]) => (
          <Card key={group} className='border-border/60'>
            <CardContent className='p-xl'>
              <h3 className='text-sm font-semibold'>{t(`${group}.title`)}</h3>
              <p className='mb-md text-xs text-muted-foreground'>{t(`${group}.subtitle`)}</p>
              {fields.map(field => (
                <NumberField
                  key={field}
                  field={field}
                  value={current[field]}
                  problem={shown(field)}
                  disabled={locked}
                  onChange={setNumber}
                  onBlur={touch}
                />
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className='flex flex-col gap-md rounded-lg border border-border/60 bg-muted/30 p-lg md:flex-row md:items-start'>
        <div className='flex-1 space-y-xs'>
          <Label htmlFor={ids.reason} className='text-sm font-medium'>
            {t('save.reason')}
          </Label>
          <Input
            id={ids.reason}
            value={reason}
            maxLength={500}
            onChange={e => setReason(e.target.value)}
            placeholder={t('save.reasonPlaceholder')}
            aria-describedby={`${ids.reason}-error`}
            aria-invalid={reasonMissing}
            disabled={locked}
          />
          <p id={`${ids.reason}-error`} className='min-h-4 text-xs text-error' role='alert'>
            {reasonMissing ? t('errors.reason') : ''}
          </p>
          <p className='text-xs text-muted-foreground'>{inForce}</p>
        </div>
        <div className='flex flex-wrap gap-sm md:pt-6'>
          <Button variant='ghost' size='sm' onClick={() => setHistoryOpen(true)}>
            <History className='me-1.5 size-3.5' aria-hidden='true' />
            {t('save.history')}
          </Button>
          {dirty && (
            <Button variant='outline' size='sm' onClick={reset} disabled={save.isPending}>
              {t('save.discard')}
            </Button>
          )}
          <Button size='sm' onClick={onSave} disabled={!dirty || save.isPending}>
            {save.isPending && (
              <Loader2 className='me-1.5 size-3.5 animate-spin' aria-hidden='true' />
            )}
            {t('save.submit', { version: (draft?.base ?? saved.version) + 1 })}
          </Button>
        </div>
      </div>

      <EngineHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        currentVersion={saved.version}
        onRestored={reset}
      />
      {wordingOpen && (
        <EngineWordingDialog
          onClose={() => setWordingOpen(false)}
          onSaved={onWordingSaved}
          active={active}
        />
      )}
    </div>
  );
}
