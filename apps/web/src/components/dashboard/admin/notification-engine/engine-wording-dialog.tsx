'use client';

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CircleAlert, Loader2, RotateCcw } from 'lucide-react';
import {
  COPY_TEXT_MAX,
  FAVORITE_BACK_COPY_SLOTS,
  NOTIFICATION_COPY_ERROR_CODES,
  type FavoriteBackCopySlot,
  type NotificationCopyErrorCode,
} from '@foodwaste/shared';
import { Button, Input, Label } from '@foodwaste/ui';

import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useCopyPreview, useEngineCopy, useSaveEngineCopy } from '@/hooks/use-notification-engine';
import { locales, localeConfig, type Locale } from '@/i18n/config';
import { actionErrorToast } from '@/lib/action-error-toast';
import {
  isOfferId,
  isOfferNotFound,
  isStaleVersion,
  readCopy,
  responseViolations,
  toCopyPayload,
  violationsBySlot,
  wordingChanged,
  type CopyByLocale,
} from '@/lib/notification-engine';
import { FailureReference } from '@/components/failure-reference';
import { toastRefusalNotice } from '@/lib/failure-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type { CopyPreviewForm, CopyViolation, EngineCopy } from '@/types/notification-engine';

import { EnginePushPreview } from './engine-push-preview';
import { EngineReasonLabel } from './engine-reason-label';

const saveError = actionErrorToast('engine-wording-save');
const NO_VIOLATIONS: readonly CopyViolation[] = Object.freeze([]);
const NO_FORMS: readonly CopyPreviewForm[] = Object.freeze([]);
/** Long enough to skip the keystrokes in a word, short enough to feel live. */
const PREVIEW_DEBOUNCE_MS = 400;

const isCopyCode = (code: string): code is NotificationCopyErrorCode =>
  (NOTIFICATION_COPY_ERROR_CODES as readonly string[]).includes(code);

/** A violation in the editor's words: the slot and language are where it is shown, so they are not repeated. */
function ViolationText({ violation }: { violation: CopyViolation }) {
  const t = useTranslations('adminNotifications.engine.wording.violations');
  const param = (name: string): string => {
    const value = violation.params[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  };
  return (
    <li className='flex items-start gap-xs text-xs text-error'>
      <CircleAlert className='mt-0.5 size-3 shrink-0' aria-hidden='true' />
      <span>
        {isCopyCode(violation.code)
          ? t(violation.code, {
              token: param('token'),
              word: param('word'),
              max: param('max'),
            })
          : violation.message}
      </span>
    </li>
  );
}

function SlotEditor({
  locale,
  slot,
  rule,
  value,
  fallback,
  changed,
  readOnly,
  violations,
  onChange,
  onReset,
}: {
  locale: Locale;
  slot: FavoriteBackCopySlot;
  rule: EngineCopy['slots'][number] | undefined;
  value: string;
  fallback: string;
  changed: boolean;
  readOnly: boolean;
  violations: readonly CopyViolation[];
  onChange: (slot: FavoriteBackCopySlot, text: string) => void;
  onReset: (slot: FavoriteBackCopySlot) => void;
}) {
  const t = useTranslations('adminNotifications.engine.wording');
  const id = useId();
  return (
    <div className='space-y-xs rounded-lg border border-border/60 p-md'>
      <div className='flex flex-wrap items-center justify-between gap-sm'>
        <Label htmlFor={id} className='text-sm font-semibold'>
          {t(`slots.${slot}.label`)}
          <span className='ms-sm text-xs font-medium text-muted-foreground'>
            {changed ? t('changed') : t('default')}
          </span>
        </Label>
        {changed && (
          <Button
            variant='ghost'
            size='sm'
            className='text-xs'
            disabled={readOnly}
            onClick={() => onReset(slot)}
          >
            <RotateCcw className='me-1.5 size-3' aria-hidden='true' />
            {t('reset')}
          </Button>
        )}
      </div>
      <p className='text-xs text-muted-foreground'>{t(`slots.${slot}.hint`)}</p>
      <Textarea
        id={id}
        lang={locale}
        dir={localeConfig[locale].direction}
        rows={slot === 'body' ? 3 : 2}
        maxLength={COPY_TEXT_MAX}
        value={value}
        readOnly={readOnly}
        onChange={e => onChange(slot, e.target.value)}
        aria-invalid={violations.length > 0}
        aria-describedby={`${id}-tokens ${id}-errors`}
        className='min-h-0 text-sm'
      />
      {changed && (
        <p className='break-words text-xs text-muted-foreground' dir='auto'>
          {t('defaultText', { text: fallback })}
        </p>
      )}
      {rule && (
        <p id={`${id}-tokens`} className='text-xs text-muted-foreground'>
          {t('tokens.allowed')}{' '}
          {rule.allowed.map(token => (
            <code
              key={token}
              dir='ltr'
              className={
                rule.required.includes(token)
                  ? 'mx-xxs rounded-sm bg-primary px-xs text-primary-foreground'
                  : 'mx-xxs rounded-sm bg-muted px-xs text-foreground'
              }
            >
              {`{${token}}`}
            </code>
          ))}
          {rule.required.length > 0 && <> · {t('tokens.requiredNote')}</>}
        </p>
      )}
      <ul id={`${id}-errors`} className='space-y-xxs' aria-live='polite'>
        {violations.map(v => (
          <ViolationText key={`${v.field}|${v.code}`} violation={v} />
        ))}
      </ul>
    </div>
  );
}

/** The admin's edits, with the version they were started from (their save's `baseVersion`). */
interface Draft {
  edits: CopyByLocale;
  baseVersion: number;
}

type SaveCopy = ReturnType<typeof useSaveEngineCopy>;

/** A wording save: the version it created, and the one it was made on. */
export interface WordingSaved {
  version: number;
  baseVersion: number;
}

/**
 * The editor, mounted only once the wording is loaded: its first render already
 * holds the stored override, so the first preview renders that, never `{}`.
 */
function WordingEditor({
  copy,
  refreshFailed,
  refreshReference,
  onRetry,
  save,
  onSaved,
  onCancel,
  dirtyRef,
  confirmingDiscard,
  onKeepEditing,
  onDiscard,
}: {
  copy: EngineCopy;
  refreshFailed: boolean;
  /** The failed refresh's reference ("Reference: ERR-..."), or null. */
  refreshReference: string | null;
  onRetry: () => void;
  save: SaveCopy;
  onSaved: (saved: WordingSaved) => void;
  onCancel: () => void;
  /** Read by the dialog when it is asked to close. */
  dirtyRef: MutableRefObject<boolean>;
  /** A close was asked with unsaved changes: the footer asks to discard them (DESIGN.md §15.6). */
  confirmingDiscard: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  const t = useTranslations('adminNotifications.engine.wording');
  const tLeave = useTranslations('common.unsavedChanges');
  const failureCopy = useFailureCopy();
  const ids = { reason: useId(), offer: useId(), discard: useId() };
  const keepRef = useRef<HTMLButtonElement>(null);

  const [draftState, setDraftState] = useState<Draft | null>(null);
  const [locale, setLocale] = useState<Locale>('en');
  const [reason, setReason] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [source, setSource] = useState<'examples' | 'offer'>('examples');
  const [offerInput, setOfferInput] = useState('');
  const [offerId, setOfferId] = useState<string | null>(null);
  const [offerInvalid, setOfferInvalid] = useState(false);
  const [saveViolations, setSaveViolations] = useState<CopyViolation[] | null>(null);
  // Saved: the page is let go as clean first (a navigation asked during the save
  // then goes ahead), and the dialog is told, and closes, on the next commit.
  const [saved, setSaved] = useState<WordingSaved | null>(null);
  const reported = useRef(false);

  const stored = useMemo(() => readCopy(copy.override), [copy.override]);
  const defaults = useMemo(() => readCopy(copy.defaults), [copy.defaults]);
  const draft = draftState?.edits ?? stored;
  // A colleague's version arriving mid-edit must meet the 409, not be overwritten.
  const baseVersion = draftState?.baseVersion ?? copy.version;
  const payload = useMemo(() => toCopyPayload(draft), [draft]);
  const dirty = useMemo(() => wordingChanged(draft, stored, defaults), [draft, stored, defaults]);
  const saving = save.isPending;

  useEffect(() => {
    if (saved === null || reported.current) return;
    reported.current = true;
    onSaved(saved);
  }, [saved, onSaved]);

  useEffect(() => {
    dirtyRef.current = dirty;
    // Reset back to what is saved while asked: nothing is left to discard.
    if (confirmingDiscard && !dirty) onKeepEditing();
  }, [dirty, dirtyRef, confirmingDiscard, onKeepEditing]);
  // The safe answer takes focus, so Enter keeps the work.
  useEffect(() => {
    if (confirmingDiscard) keepRef.current?.focus();
  }, [confirmingDiscard]);

  const previewCopy = useDebouncedValue(payload, PREVIEW_DEBOUNCE_MS);
  const previewKey = useMemo(() => JSON.stringify(previewCopy), [previewCopy]);
  // "A real offer" with no id asks nothing; its key would otherwise read the examples' cache entry.
  const previewActive = source === 'examples' || offerId !== null;
  const preview = useCopyPreview(
    previewCopy,
    previewKey,
    source === 'offer' ? offerId : null,
    previewActive,
  );
  const shown = previewActive ? preview.data : undefined;
  const previewFailed = previewActive && preview.isError;
  const previewFailure = previewFailed
    ? failureCopy(preview.error, t('preview.errorDescription'))
    : null;

  // After a refused save the server's list is shown until the draft changes again.
  const violations = useMemo(
    () => saveViolations ?? shown?.violations ?? NO_VIOLATIONS,
    [saveViolations, shown],
  );
  const bySlot = useMemo(() => violationsBySlot(violations), [violations]);
  const countFor = (l: Locale) =>
    FAVORITE_BACK_COPY_SLOTS.reduce((n, slot) => n + (bySlot.get(`${l}.${slot}`)?.length ?? 0), 0);

  const edit = (next: CopyByLocale) => {
    setSaveViolations(null);
    setDraftState(previous => ({
      edits: next,
      baseVersion: previous?.baseVersion ?? copy.version,
    }));
  };
  const setSlot = (l: Locale, slot: FavoriteBackCopySlot, text: string) =>
    edit({ ...draft, [l]: { ...draft[l], [slot]: text } });
  const resetSlot = (l: Locale, slot: FavoriteBackCopySlot) => {
    const { [slot]: _removed, ...rest } = draft[l];
    edit({ ...draft, [l]: rest });
  };

  const showOffer = () => {
    const id = offerInput.trim();
    if (!isOfferId(id)) {
      setOfferInvalid(true);
      return;
    }
    setOfferInvalid(false);
    setOfferId(id);
  };
  const changeOfferInput = (value: string) => {
    setOfferInput(value);
    // The preview describes the id it was asked for: once the field says another, it goes.
    if (offerId !== null && value.trim() !== offerId) setOfferId(null);
  };

  const onSave = () => {
    setAttempted(true);
    if (!dirty || reason.trim() === '') return;
    save.mutate(
      { baseVersion, reason: reason.trim(), copy: payload },
      {
        onSuccess: result => {
          saveError.clear();
          toast.success(t('saved', { version: result.version }));
          setSaved({ version: result.version, baseVersion });
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('saveFailed'));
          if (isStaleVersion(error)) {
            saveError.clear();
            setDraftState(null);
            // The page's own words for a newer version; the reference still goes with them.
            toastRefusalNotice(t('staleVersion'), reference);
            return;
          }
          const refused = responseViolations(error);
          if (refused.length > 0) {
            // The refused wording is marked on its slots; the toast says so, with the reference.
            setSaveViolations(refused);
            saveError.show(t('refused'), reference);
            return;
          }
          saveError.show(message, reference);
        },
      },
    );
  };

  const reasonMissing = attempted && dirty && reason.trim() === '';
  const forms = shown?.forms ?? NO_FORMS;
  const failing = forms.filter(form => form.failures.length > 0).length;
  const offerPreview =
    source === 'offer' && shown && shown.sendableNow !== null ? shown : undefined;
  const offerNotFound = source === 'offer' && previewFailed && isOfferNotFound(preview.error);

  const examplesSummary =
    failing > 0
      ? t('preview.examplesFailing', { failing, total: forms.length })
      : violations.length > 0
        ? t('preview.examplesWording')
        : t('preview.examplesOk', { total: forms.length });

  return (
    <>
      <UnsavedChangesGuard when={dirty && saved === null} what={t('unsavedWhat')} />
      {refreshFailed && (
        <AdminErrorState
          title={t('refreshError.title')}
          description={t('refreshError.description')}
          reference={refreshReference}
          retryLabel={t('loadError.retry')}
          onRetry={onRetry}
        />
      )}
      <div className='grid grid-cols-1 gap-xl lg:grid-cols-[1fr_20rem]'>
        <Tabs value={locale} onValueChange={v => setLocale(locales.find(l => l === v) ?? 'en')}>
          <TabsList>
            {locales.map(l => {
              const count = countFor(l);
              return (
                <TabsTrigger key={l} value={l} className='text-xs'>
                  {localeConfig[l].nativeName}
                  {count > 0 && (
                    <span className='ms-xs rounded-full bg-destructive px-xs text-xs text-destructive-foreground'>
                      <span className='sr-only'>{t('problems', { count })}</span>
                      <span aria-hidden='true'>{count}</span>
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {locales.map(l => (
            <TabsContent key={l} value={l} className='mt-md space-y-md'>
              {(bySlot.get('form') ?? []).length > 0 && (
                <ul className='space-y-xxs'>
                  {(bySlot.get('form') ?? []).map(v => (
                    <ViolationText key={`${v.field}|${v.code}`} violation={v} />
                  ))}
                </ul>
              )}
              {FAVORITE_BACK_COPY_SLOTS.map(slot => (
                <SlotEditor
                  key={slot}
                  locale={l}
                  slot={slot}
                  rule={copy.slots.find(r => r.slot === slot)}
                  value={draft[l][slot] ?? defaults[l][slot] ?? ''}
                  fallback={defaults[l][slot] ?? ''}
                  changed={draft[l][slot] !== undefined}
                  readOnly={saving}
                  violations={bySlot.get(`${l}.${slot}`) ?? []}
                  onChange={(s, text) => setSlot(l, s, text)}
                  onReset={s => resetSlot(l, s)}
                />
              ))}
            </TabsContent>
          ))}
        </Tabs>

        <aside className='space-y-md lg:sticky lg:top-0 lg:self-start'>
          <Tabs value={source} onValueChange={v => setSource(v === 'offer' ? 'offer' : 'examples')}>
            <TabsList className='w-full'>
              <TabsTrigger value='examples' className='flex-1 text-xs'>
                {t('preview.examples')}
              </TabsTrigger>
              <TabsTrigger value='offer' className='flex-1 text-xs'>
                {t('preview.offer')}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {source === 'offer' && (
            <div className='space-y-xs'>
              <Label htmlFor={ids.offer} className='text-xs font-medium'>
                {t('preview.offerId')}
              </Label>
              <div className='flex gap-sm'>
                <Input
                  id={ids.offer}
                  dir='ltr'
                  value={offerInput}
                  onChange={e => changeOfferInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && showOffer()}
                  aria-invalid={offerInvalid || offerNotFound}
                  aria-describedby={`${ids.offer}-error`}
                  className='font-mono text-xs'
                />
                <Button variant='outline' size='sm' onClick={showOffer}>
                  {t('preview.show')}
                </Button>
              </div>
              <p id={`${ids.offer}-error`} className='min-h-4 text-xs text-error' role='alert'>
                {offerInvalid
                  ? t('preview.offerInvalid')
                  : offerNotFound
                    ? t('preview.offerNotFound')
                    : ''}
              </p>
              {offerNotFound && previewFailure && (
                <FailureReference reference={previewFailure.reference} />
              )}
            </div>
          )}

          <div aria-busy={previewActive && preview.isFetching}>
            {previewActive && preview.isPending && preview.fetchStatus !== 'idle' && (
              <Skeleton className='h-72 rounded-2xl' />
            )}
            {!previewActive && (
              <p className='rounded-lg border border-dashed border-border p-md text-center text-xs text-muted-foreground'>
                {t('preview.offerEmpty')}
              </p>
            )}
            {previewFailure && !offerNotFound && (
              <AdminErrorState
                title={t('preview.error')}
                description={previewFailure.message}
                reference={previewFailure.reference}
                retryLabel={t('loadError.retry')}
                onRetry={() => void preview.refetch()}
              />
            )}
            {forms.length > 0 && !previewFailed && (
              <EnginePushPreview forms={forms} limits={copy.limits} />
            )}
          </div>

          {source === 'examples' && shown && !previewFailed && (
            <p className='text-xs text-muted-foreground'>{examplesSummary}</p>
          )}
          {offerPreview && !previewFailed && (
            <>
              <p className='text-xs'>
                {offerPreview.sendableNow ? (
                  <span className='font-semibold text-primary'>{t('preview.sendableNow')}</span>
                ) : (
                  <>
                    <span className='font-semibold'>{t('preview.notSendable')}</span>{' '}
                    <EngineReasonLabel reason={offerPreview.reason} />
                  </>
                )}
              </p>
              {failing > 0 && (
                <p className='text-xs text-error'>
                  {t('preview.offerFailing', { failing, total: forms.length })}
                </p>
              )}
              {forms.length === 0 && (
                <p className='text-xs text-muted-foreground'>{t('preview.offerNoForms')}</p>
              )}
            </>
          )}
        </aside>
      </div>

      {confirmingDiscard ? (
        <DialogFooter className='gap-sm border-t border-border/60 pt-md sm:items-center'>
          <p id={ids.discard} className='flex-1 text-sm font-medium'>
            {tLeave('discardTitle', { what: t('unsavedWhat') })}
          </p>
          <div role='group' aria-labelledby={ids.discard} className='flex gap-sm'>
            <Button ref={keepRef} variant='outline' size='sm' onClick={onKeepEditing}>
              {tLeave('stay')}
            </Button>
            <Button variant='destructive' size='sm' onClick={onDiscard}>
              {tLeave('discard')}
            </Button>
          </div>
        </DialogFooter>
      ) : (
        <DialogFooter className='gap-sm border-t border-border/60 pt-md sm:items-start'>
          <div className='flex-1 space-y-xs'>
            <Label htmlFor={ids.reason} className='text-xs font-medium'>
              {t('reason')}
            </Label>
            <Input
              id={ids.reason}
              value={reason}
              maxLength={500}
              readOnly={saving}
              onChange={e => setReason(e.target.value)}
              aria-describedby={`${ids.reason}-error`}
              aria-invalid={reasonMissing}
            />
            <p id={`${ids.reason}-error`} className='min-h-4 text-xs text-error' role='alert'>
              {reasonMissing ? t('reasonRequired') : ''}
            </p>
          </div>
          <Button variant='outline' size='sm' onClick={onCancel} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button size='sm' onClick={onSave} disabled={!dirty || saving}>
            {saving && <Loader2 className='me-1.5 size-3.5 animate-spin' aria-hidden='true' />}
            {t('save', { version: baseVersion + 1 })}
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

/**
 * The favourite-back wording, per language, with the push as it will be sent.
 * `onSaved` hears each save before the dialog closes: settings and wording
 * share one version counter, so an open settings draft can follow it.
 */
export function EngineWordingDialog({
  onClose,
  onSaved,
  active = true,
}: {
  onClose: () => void;
  onSaved?: (saved: WordingSaved) => void;
  /** False once the page shows another tab (Back / Forward): the dialog asks to close. */
  active?: boolean;
}) {
  const t = useTranslations('adminNotifications.engine.wording');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const copy = useEngineCopy(true);
  const save = useSaveEngineCopy();
  const copyFailure = copy.isError ? failureCopy(copy.error, t('loadError.description')) : null;
  const dirtyRef = useRef(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // A save in flight keeps the dialog open: closing it would drop the save's answer
  // (its toast, a refusal on the slots, the 409) with the unmounted editor. Unsaved
  // changes are not dropped without asking (DESIGN.md §15.6).
  const close = () => {
    if (save.isPending) return;
    if (dirtyRef.current) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  };
  const keepEditing = useCallback(() => setConfirmingDiscard(false), []);

  // Another tab came up under the dialog (Back / Forward between ?tab= entries):
  // a clean dialog closes, a dirty one asks, never a silent loss.
  const closeAsTabLeft = useEffectEvent(close);
  useEffect(() => {
    if (!active) closeAsTabLeft();
  }, [active]);

  return (
    <Dialog open onOpenChange={open => !open && close()}>
      <DialogContent
        className='max-h-[90vh] w-full max-w-5xl overflow-y-auto'
        closeDisabled={save.isPending}
        closeLabel={tCommon('close')}
        onEscapeKeyDown={event => {
          // Esc on the question answers it: keep editing.
          if (!confirmingDiscard) return;
          event.preventDefault();
          setConfirmingDiscard(false);
        }}
      >
        <DialogHeader className='pe-lg'>
          <DialogTitle className='text-base'>{t('title')}</DialogTitle>
          <DialogDescription className='text-xs'>{t('subtitle')}</DialogDescription>
        </DialogHeader>

        {copy.isPending && <Skeleton className='h-96 rounded-lg' />}
        {copyFailure && !copy.data && (
          <AdminErrorState
            variant='block'
            title={t('loadError.title')}
            description={copyFailure.message}
            reference={copyFailure.reference}
            retryLabel={t('loadError.retry')}
            onRetry={() => void copy.refetch()}
          />
        )}
        {copy.data && (
          <WordingEditor
            copy={copy.data}
            refreshFailed={copy.isError}
            refreshReference={copyFailure?.reference ?? null}
            onRetry={() => void copy.refetch()}
            save={save}
            onSaved={saved => {
              onSaved?.(saved);
              onClose();
            }}
            onCancel={close}
            dirtyRef={dirtyRef}
            confirmingDiscard={confirmingDiscard}
            onKeepEditing={keepEditing}
            onDiscard={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
