'use client';

import React, { useState, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, CircleAlert, CircleCheck, Flame, Lock } from 'lucide-react';
import { formatOfferWeight, OFFER_DISCOUNT_PERCENT, OFFER_WEIGHT_KG } from '@foodwaste/shared';
import { cn } from '@foodwaste/ui';
import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import { useMyEstablishment, useCreateOneOffOffer } from '@/hooks/use-merchant-dashboard';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type { CreateOneOffOfferPayload, MyEstablishment, OfferBagType } from '@/types/dashboard';
import { parseWeightInput, WEIGHT_INPUT_MAX_LENGTH } from './offer-weight';
import { OfferCardField, usePhotoPick } from './photo-field';
import {
  OfferWindow,
  OfferWindowColumn,
  OfferWindowSection,
  OfferWindowSkeleton,
} from './offer-window/offer-window';
import { customerPays } from './offer-window/offer-price';
import { PriceBlock } from './offer-window/price-block';
import { QuantityStepper } from './offer-window/quantity-stepper';
import { typedDir } from './offer-window/typed-dir';
import { shopPublishBlock, type ShopPublishBlock } from './shop-publish-block';
import { PriceGuidance } from './price-guidance';
import { OfferItemPicker, type OfferItem } from './offer-item-picker';
import { UNTIL_TIMES, availableFromTimes } from './reactivate-window';
import { TUNIS_TIME_ZONE, clockTime, tunisNow, tunisWallTime } from '@/lib/tunis-clock';

// ─── Constants ────────────────────────────────────────────────────────────────

const MIN_DISCOUNT_PCT = OFFER_DISCOUNT_PERCENT.min;
/** Matches @MinLength(20) on the backend CreateOfferDto. */
const MIN_DESCRIPTION_CHARS = 20;
/** Matches @MinLength(5) on the backend CreateOfferDto title. */
const MIN_TITLE_CHARS = 5;
const MAX_QUANTITY = 100;
const MAX_PRICE = 100;
const DEFAULT_PRICE = 10;
const DEFAULT_DISCOUNT = 50;

/**
 * Every label in this panel is resolved through next-intl. The messages carry
 * no compile-time key type in this app, so the translator is passed to the pure
 * helpers below under a narrow alias rather than a full next-intl generic.
 */
type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * What a one-off offer can be. Daily Surprise Bags have their own section with
 * a weekly plan (owner, 2026-12-04, C16), so this form makes the other two and
 * opens on the first.
 */
type OneOffOfferType = Exclude<OfferBagType, 'surprise_bag'>;
const BAG_TYPE_OPTIONS: readonly OneOffOfferType[] = ['specific_items', 'meal_deal'];
const DEFAULT_BAG_TYPE: OneOffOfferType = 'specific_items';

function isOneOffOfferType(value: string): value is OneOffOfferType {
  return (BAG_TYPE_OPTIONS as readonly string[]).includes(value);
}

/** The create form's two ways out: on sale at once, or kept as a draft. */
type SubmitAction = 'publish' | 'draft';

const INPUT =
  'h-11 w-full rounded-md border border-input bg-background px-sm text-md md:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors';

const PICKUP_PRESETS = [
  { key: 'lunch', from: '12:00', until: '14:00' },
  { key: 'dinner', from: '18:00', until: '21:00' },
  { key: 'allDay', from: '08:00', until: '22:00' },
] as const;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/*
 * Every "now" and "today" below is the Tunisia clock (`lib/tunis-clock`), not
 * the browser's: the windows are sent as Tunisia wall times with
 * `timezone: 'Africa/Tunis'`, and the server converts them (Luxon). "Right
 * now" is sent as the real instant, which the server takes as it is.
 */

/** The Tunisia time of day at `now`, "HH:MM": the display and the slot start. */
function tunisClockTime(now: Date = new Date()): string {
  return clockTime(tunisNow(now).minutes);
}

/** Minutes since midnight of a From value; 'now' is the Tunisia clock at `now`. */
function fromMinutesOf(from: string, now: Date = new Date()): number {
  if (from === 'now') return tunisNow(now).minutes;
  const [h = 0, m = 0] = from.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Returns FROM time options for today.
 * Buffer reduced to 10 min so merchants aren't punished for opening the app
 * a few minutes before a slot (e.g. 22:05 → still sees 22:30, not 23:00).
 * The special sentinel 'now' is prepended so merchants can start immediately.
 */
function getAvailableFromTimes(day: 'today' | 'tomorrow'): readonly string[] {
  return availableFromTimes(day, 10);
}

/** Returns Until options that are strictly after the selected From time.
 *  '00:00' is treated as midnight (24:00) so it always appears when valid. */
function getAvailableUntilTimes(from: string): string[] {
  const fromMins = fromMinutesOf(from);
  return UNTIL_TIMES.filter(t => {
    const [h = 0, m = 0] = t.split(':').map(Number);
    const tMins = h === 0 && m === 0 ? 24 * 60 : h * 60 + m;
    return tMins > fromMins;
  });
}

/**
 * The description a customer reads on the offer.
 *
 * One generic sentence used to be generated for all three types, which sold a
 * surprise bag the same way as a named dish. They are not the same promise: a
 * surprise bag's whole appeal is that nobody knows yet what will be left, and a
 * description that glosses over it reads as vague rather than exciting. Each
 * type gets copy that says what that type actually offers.
 *
 * Pre-filled, not imposed - the merchant edits it in the form below. Backend
 * requires 20 characters minimum; all three clear that comfortably.
 */
function autoDescription(t: Translate, type: OneOffOfferType, title: string, qty: number): string {
  // `autoDescription.*` carries one key per type the form offers; the i18n
  // suite asserts each exists in all three locales.
  return t(`autoDescription.${type}`, { title, qty });
}

// ─── Validation ───────────────────────────────────────────────────────────────

function validatePublishForm({
  t,
  establishment,
  pickupFrom,
  pickupUntil,
  parsedPrice,
  discount,
  title,
  description,
  weightKg,
}: {
  t: Translate;
  establishment: Pick<MyEstablishment, '_id'> | null | undefined;
  pickupFrom: string;
  pickupUntil: string;
  parsedPrice: number;
  discount: number;
  title: string;
  description: string;
  weightKg: number | null;
}): string | null {
  if (!establishment?._id) return t('errors.establishmentMissing');
  if (!pickupFrom || !pickupUntil) return t('errors.pickupWindowMissing');
  if (parsedPrice <= 0) return t('errors.priceInvalid');
  if (discount < MIN_DISCOUNT_PCT) return t('errors.discountTooLow', { min: MIN_DISCOUNT_PCT });
  if (title.trim().length < MIN_TITLE_CHARS)
    return t('errors.titleTooShort', { min: MIN_TITLE_CHARS });
  // Backend requires 20; catching it here means a cleared box gets a sentence
  // rather than a 400.
  if (description.trim().length < MIN_DESCRIPTION_CHARS)
    return t('errors.descriptionTooShort', { min: MIN_DESCRIPTION_CHARS });
  if (Number.isNaN(weightKg))
    return t('errors.weightInvalid', { min: OFFER_WEIGHT_KG.min, max: OFFER_WEIGHT_KG.max });
  return null;
}

/** The line under Publish for each reason the shop cannot publish now. */
const PUBLISH_BLOCKED = {
  subscriptionSuspended: 'blockedSuspended',
  pending: 'publishNeedsApproval',
  suspended: 'publishShopSuspended',
  rejected: 'publishShopRejected',
  inactive: 'publishShopInactive',
} as const satisfies Record<ShopPublishBlock, string>;

// ─── Panel ────────────────────────────────────────────────────────────────────

interface OneOffOfferPanelProps {
  open: boolean;
  onClose: () => void;
}

export function OneOffOfferPanel({ open, onClose }: OneOffOfferPanelProps) {
  const t = useTranslations('dashboard.surpriseBag') as Translate;
  const defaultTitle = t('defaultTitle');

  // ── Form state ──────────────────────────────────────────────────────────
  const [title, setTitle] = useState(defaultTitle);
  const [quantity, setQuantity] = useState(1);
  const [bagType, setBagType] = useState<OneOffOfferType>(DEFAULT_BAG_TYPE);
  const [description, setDescription] = useState(() =>
    autoDescription(t, DEFAULT_BAG_TYPE, defaultTitle, 1),
  );
  // Once the merchant edits the text we stop regenerating it. Without this,
  // switching type or renaming would silently discard what they wrote.
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [rawWeight, setRawWeight] = useState('');
  const [items, setItems] = useState<OfferItem[]>([]);
  const [rawPrice, setRawPrice] = useState(DEFAULT_PRICE.toFixed(3));
  const [discount, setDiscount] = useState<number>(DEFAULT_DISCOUNT);
  const [pickupDay, setPickupDay] = useState<'today' | 'tomorrow'>('today');
  const [pickupFrom, setPickupFrom] = useState<string>(PICKUP_PRESETS[0].from);
  const [pickupUntil, setPickupUntil] = useState<string>(PICKUP_PRESETS[0].until);
  const [customOpen, setCustomOpen] = useState(false);
  const photo = usePhotoPick();
  const imageFile = photo.picked?.file ?? null;
  const clearPhoto = photo.clear;
  const [errorMsg, setErrorMsg] = useState('');
  /** The server's reference for the failure in `errorMsg` ("Reference: ERR-..."); null for none. */
  const [errorRef, setErrorRef] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState('');
  /**
   * Which button's request is on its way: each shows its own progress, and
   * both are disabled until it answers, so a double click sends one request.
   * Set in the click itself, not left to `mutation.isPending`, which turns
   * true only once the mutation starts.
   */
  const [pendingAction, setPendingAction] = useState<SubmitAction | null>(null);

  // ── Data ────────────────────────────────────────────────────────────────
  const { data: establishment, isLoading: estLoading } = useMyEstablishment();
  const mutation = useCreateOneOffOffer();
  const failureCopy = useFailureCopy();

  // ── Computed ─────────────────────────────────────────────────────────────
  const parsedPrice = Math.max(0, Number.parseFloat(rawPrice) || 0);
  // To the millime, as the offer is sent (`customerPays`, shared with the Surprise Bag form).
  const discountedPrice = parsedPrice > 0 ? customerPays(parsedPrice, discount) : 0;

  // The form can be sent: nothing on its way, not already saved, filled in.
  const canSubmit =
    !mutation.isPending &&
    pendingAction === null &&
    !successMsg &&
    !!establishment &&
    !!pickupFrom &&
    !!pickupUntil &&
    parsedPrice > 0 &&
    discount >= MIN_DISCOUNT_PCT &&
    title.trim().length >= MIN_TITLE_CHARS;
  // What the server would refuse, said before the merchant tries (the rules
  // of `offers-page.tsx`, `shopPublishBlock`): a suspended subscription saves
  // nothing, not even a draft; a shop that cannot publish (awaiting approval,
  // suspended, not approved, inactive) saves drafts only, and says which.
  // Nothing is said while the shop is still loading.
  const publishBlock = shopPublishBlock(establishment);
  const subscriptionSuspended = publishBlock === 'subscriptionSuspended';
  const blockedReason = publishBlock ? t(PUBLISH_BLOCKED[publishBlock]) : null;
  const canPublishNow = canSubmit && blockedReason === null;
  const canSaveDraft = canSubmit && !subscriptionSuspended;

  // ── Sync pickupFrom when custom opens or day changes ────────────────────
  // Fixes stale controlled-select: if pickupFrom is not in the available list
  // (e.g. preset "Lunch 12:00" while today's clock is past 12:00), the browser
  // displays the first real option visually while React holds the old value,
  // so the first onChange never fires. We correct state immediately.
  /*
   * Keep the From select on a value it actually offers.
   *
   * Corrected during render: the reason this exists is that the <select>
   * displays the first real option while React still holds the stale value, so
   * the first onChange never fires. An effect fixed that a commit too late -
   * the mismatched frame was still painted. Adjusting here means the select and
   * the state agree on the render that reaches the screen.
   */
  const [lastFromInputs, setLastFromInputs] = useState({ pickupDay, customOpen });
  if (lastFromInputs.pickupDay !== pickupDay || lastFromInputs.customOpen !== customOpen) {
    setLastFromInputs({ pickupDay, customOpen });
    const available = getAvailableFromTimes(pickupDay);
    if (pickupFrom !== 'now') {
      // 'now' is always valid for today
      if (pickupDay === 'today' && available.length === 0) {
        // No scheduled slots remain - only 'now' is valid
        setPickupFrom('now');
      } else if (!available.includes(pickupFrom)) {
        setPickupFrom(available[0] ?? PICKUP_PRESETS[0].from);
      }
    }
  }

  // ── Sync pickupUntil when pickupFrom changes ──────────────────────────────
  // Ensures the Until select never holds a value that's before From.
  // Defaults to ~1 hr after From; falls back to first valid slot.
  /*
   * Keep Until after From, defaulting to roughly an hour later. Same reasoning
   * as the From correction above: done during render so the two selects are
   * never painted in a contradictory state.
   */
  const [lastFrom, setLastFrom] = useState(pickupFrom);
  if (lastFrom !== pickupFrom) {
    setLastFrom(pickupFrom);
    const available = getAvailableUntilTimes(pickupFrom);
    if (!available.includes(pickupUntil)) {
      const fromMins = fromMinutesOf(pickupFrom);
      const oneHourSlot = available.find(slot => {
        const [h = 0, m = 0] = slot.split(':').map(Number);
        return (h === 0 && m === 0 ? 1440 : h * 60 + m) >= fromMins + 60;
      });
      setPickupUntil(oneHourSlot ?? available[0] ?? '00:00');
    }
  }

  // ── Esc key ──────────────────────────────────────────────────────────────
  // An open custom range takes the first Esc; the window closes on the next.
  const closeCustomRangeFirst = useCallback(
    (event: KeyboardEvent) => {
      if (!customOpen) return;
      event.preventDefault();
      setCustomOpen(false);
    },
    [customOpen],
  );

  // Keep the suggestion in step with the type, title and quantity - until the
  // merchant writes their own, at which point it is theirs and we leave it be.
  /*
   * The suggestion follows type/title/quantity until the merchant edits it,
   * after which the text is theirs. Recomputed on the render where an input
   * changed rather than in an effect, so the textarea never shows the previous
   * suggestion for a frame before catching up.
   */
  const nextSuggestion = descriptionTouched
    ? null
    : autoDescription(t, bagType, title.trim() || defaultTitle, quantity);
  if (nextSuggestion !== null && nextSuggestion !== description) {
    setDescription(nextSuggestion);
  }

  // ── Reset on open ────────────────────────────────────────────────────────
  /*
   * Reset the form each time the panel opens.
   *
   * Adjusted on the open transition during render, not in an effect. React
   * discards the in-progress render and re-runs the component with the reset
   * values before committing, so a merchant never sees the previous bag's
   * details flash before the form clears - which is what the effect version
   * did, and what react-hooks reports as a cascading render.
   *
   * A `key` on the call sites would be the shorter fix, but this panel stays
   * mounted while closed and fades out via `opacity-0` (see the backdrop
   * below). Remounting it would cut the close animation.
   */
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTitle(defaultTitle);
      setQuantity(1);
      setBagType(DEFAULT_BAG_TYPE);
      setDescription(autoDescription(t, DEFAULT_BAG_TYPE, defaultTitle, 1));
      setDescriptionTouched(false);
      setRawWeight('');
      setItems([]);
      setRawPrice(DEFAULT_PRICE.toFixed(3));
      setDiscount(DEFAULT_DISCOUNT);
      setPickupDay('today');
      setPickupFrom(PICKUP_PRESETS[0].from);
      setPickupUntil(PICKUP_PRESETS[0].until);
      setCustomOpen(false);
      clearPhoto();
      setErrorMsg('');
      setErrorRef(null);
      setSuccessMsg('');
    }
  }

  // ── Handlers ─────────────────────────────────────────────────────────────
  // A typed or stepped number, kept within 1..MAX_QUANTITY; a box left empty keeps the last one.
  const setQuantityText = useCallback((text: string) => {
    const v = Number.parseInt(text, 10);
    if (!Number.isNaN(v)) setQuantity(Math.min(MAX_QUANTITY, Math.max(1, v)));
  }, []);

  const handlePriceChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const inputVal = e.target.value;
      const isGrowing = inputVal.length > rawPrice.length;

      // Keep only digits and at most one dot
      let val = inputVal.replaceAll(/[^\d.]/g, '');
      const firstDot = val.indexOf('.');
      if (firstDot !== -1) {
        val = val.slice(0, firstDot + 1) + val.slice(firstDot + 1).replaceAll(/\./g, '');
      }

      // Cap to 3 decimal places
      const dotIdx = val.indexOf('.');
      if (dotIdx !== -1) {
        val = val.slice(0, dotIdx + 4);
      }

      // Auto-insert dot after the 3rd integer digit (only when typing forward)
      if (isGrowing && !val.includes('.') && val.length >= 3) {
        val = val.slice(0, 3) + '.' + (val.length > 3 ? val.slice(3) : '');
      }

      // Enforce max 100.000
      const num = Number.parseFloat(val);
      if (!Number.isNaN(num) && num > MAX_PRICE) {
        val = MAX_PRICE.toFixed(3);
      }

      setRawPrice(val);
    },
    [rawPrice],
  );

  const submit = useCallback(
    async (action: SubmitAction) => {
      setErrorMsg('');
      setErrorRef(null);
      setSuccessMsg('');

      const weightKg = parseWeightInput(rawWeight);
      const validationError = validatePublishForm({
        t,
        establishment,
        pickupFrom,
        pickupUntil,
        parsedPrice,
        discount,
        title,
        description,
        weightKg,
      });
      if (validationError) {
        setErrorMsg(validationError);
        return;
      }

      // One instant for the whole payload: 'now' is the Tunisia clock at it.
      const nowSnapshot = new Date();
      const fromMins = fromMinutesOf(pickupFrom, nowSnapshot);

      const [untilH = 0, untilM = 0] = pickupUntil.split(':').map(Number);
      // Treat until "00:00" as 24:00 (midnight end-of-day) for comparison
      const untilMins = untilH === 0 && untilM === 0 ? 24 * 60 : untilH * 60 + untilM;

      if (untilMins <= fromMins) {
        setErrorMsg(t('errors.endBeforeStart'));
        return;
      }
      // Skip past-time check for 'now' - current time is always valid
      const currentMins = tunisNow(nowSnapshot).minutes;
      if (pickupDay === 'today' && pickupFrom !== 'now' && fromMins <= currentMins) {
        setErrorMsg(t('errors.startPassed'));
        return;
      }

      const untilOverflow = untilH === 0 && untilM === 0; // midnight rolls to next day
      const resolvedFromLabel = pickupFrom === 'now' ? tunisClockTime(nowSnapshot) : pickupFrom;

      const payload: CreateOneOffOfferPayload = {
        title: title.trim(),
        description: description.trim(),
        establishmentId: establishment?._id ?? '',
        type: bagType,
        pricing: {
          originalPrice: Number.parseFloat(parsedPrice.toFixed(3)),
          discountedPrice,
        },
        totalQuantity: quantity,
        // What it holds; none sent leaves the offer's categories as before.
        ...(items.length > 0 ? { items } : {}),
        // "1.5 kg": the form the server's weight reader parses (number + unit).
        ...(weightKg === null ? {} : { estimatedWeight: formatOfferWeight(weightKg) }),
        availableFrom:
          pickupFrom === 'now'
            ? nowSnapshot.toISOString()
            : tunisWallTime(pickupDay, pickupFrom, false, nowSnapshot),
        availableUntil: tunisWallTime(pickupDay, pickupUntil, untilOverflow, nowSnapshot),
        pickupTimeSlots: [{ startTime: resolvedFromLabel, endTime: pickupUntil }],
        isPickupToday: pickupDay === 'today',
        isPickupTomorrow: pickupDay === 'tomorrow',
        timezone: TUNIS_TIME_ZONE,
        publish: action === 'publish',
      };

      setPendingAction(action);
      try {
        await mutation.mutateAsync({ payload, imageFile });
        setSuccessMsg(
          action === 'publish' ? t('publishSuccess', { count: quantity }) : t('draftSuccess'),
        );
        setTimeout(onClose, 1200);
      } catch (error) {
        // The server's own reason and its reference; the fallback only when
        // no answer came (offline, a timeout, a proxy page).
        const copy = failureCopy(error, t('errors.createFailed'));
        setErrorMsg(copy.message);
        setErrorRef(copy.reference);
      } finally {
        setPendingAction(null);
      }
    },
    [
      t,
      establishment,
      pickupFrom,
      pickupUntil,
      parsedPrice,
      discountedPrice,
      discount,
      title,
      description,
      rawWeight,
      items,
      quantity,
      bagType,
      pickupDay,
      imageFile,
      mutation,
      onClose,
      failureCopy,
    ],
  );
  const publishNow = useCallback(() => void submit('publish'), [submit]);
  const saveDraft = useCallback(() => void submit('draft'), [submit]);

  // ── Render ───────────────────────────────────────────────────────────────
  const message = errorMsg ? (
    <div
      role='alert'
      className='flex items-start gap-sm rounded-lg bg-red-50 border border-red-200 px-md py-sm'
    >
      <CircleAlert className='h-4 w-4 text-red-500 mt-xxs shrink-0' aria-hidden='true' />
      <div className='min-w-0 space-y-xs'>
        <p className='text-xs text-red-700'>{errorMsg}</p>
        <FailureReference reference={errorRef} />
      </div>
    </div>
  ) : successMsg ? (
    <div className='flex items-center gap-sm rounded-lg bg-emerald-50 border border-emerald-200 px-md py-sm'>
      <CircleCheck className='h-4 w-4 text-emerald-500 shrink-0' aria-hidden='true' />
      <p className='text-xs font-medium text-emerald-700'>{successMsg}</p>
    </div>
  ) : !estLoading && !establishment ? (
    <div className='flex items-center gap-sm rounded-lg bg-amber-50 border border-amber-200 px-md py-sm'>
      <CircleAlert className='h-4 w-4 text-amber-500 shrink-0' aria-hidden='true' />
      <p className='text-xs text-amber-700'>{t(`noEstablishment`)}</p>
    </div>
  ) : blockedReason ? (
    <p className='flex items-start gap-1.5 text-xs text-amber-700'>
      <Lock className='h-3.5 w-3.5 shrink-0 mt-xxs' aria-hidden='true' />
      {blockedReason}
    </p>
  ) : null;

  return (
    <OfferWindow
      open={open}
      onClose={onClose}
      closeLabel={t(`close`)}
      title={t(`title`)}
      intro={t(`subtitle`)}
      busy={pendingAction !== null}
      onEscapeKeyDown={closeCustomRangeFirst}
      message={message}
      actions={
        <>
          <Button variant='outline' onClick={saveDraft} disabled={!canSaveDraft}>
            {pendingAction === 'draft' ? (
              <>
                <Flame className='animate-spin' aria-hidden='true' />
                {t(`savingDraft`)}
              </>
            ) : (
              t(`saveDraft`)
            )}
          </Button>
          <Button onClick={publishNow} disabled={!canPublishNow}>
            {pendingAction === 'publish' ? (
              <>
                <Flame className='animate-spin' aria-hidden='true' />
                {t(`publishing`)}
              </>
            ) : (
              t(`publishNow`)
            )}
          </Button>
        </>
      }
    >
      {estLoading ? (
        <OfferWindowSkeleton label={t(`loadingEstablishment`)} />
      ) : (
        <>
          <OfferWindowColumn>
            <OfferCardField
              copy={{
                label: t(`offerImage`),
                hint: t(`imageFormats`),
                cta: t(`uploadCta`),
                previewAlt: t(`imagePreviewAlt`),
                remove: t(`removeImage`),
              }}
              picked={photo.picked}
              onPick={photo.pick}
              onRemove={clearPhoto}
              shop={establishment}
              name={title.trim() || defaultTitle}
              originalPrice={parsedPrice > 0 ? parsedPrice : null}
              customerPrice={discountedPrice > 0 ? discountedPrice : null}
            />

            {/* Item Name */}
            <div className='space-y-xs'>
              <label htmlFor='offer-title' className='block text-xs font-semibold text-slate-700'>
                {t(`itemName`)}
              </label>
              <input
                id='offer-title'
                dir={typedDir(title)}
                type='text'
                value={title}
                onChange={e => setTitle(e.target.value)}
                maxLength={100}
                className={INPUT}
                placeholder={t(`itemNamePlaceholder`)}
              />
            </div>

            {/* Description - pre-written per type, the merchant's to change */}
            <div className='space-y-xs'>
              <div className='flex items-baseline justify-between gap-sm'>
                <label
                  htmlFor='offer-description'
                  className='block text-xs font-semibold text-slate-700'
                >
                  {t(`description`)}
                </label>
                {descriptionTouched && (
                  <button
                    type='button'
                    onClick={() => setDescriptionTouched(false)}
                    className='text-xs font-medium text-primary-500 hover:underline'
                  >
                    {t(`resetSuggestion`)}
                  </button>
                )}
              </div>
              <textarea
                id='offer-description'
                dir={typedDir(description)}
                value={description}
                onChange={e => {
                  setDescription(e.target.value);
                  setDescriptionTouched(true);
                }}
                rows={3}
                maxLength={500}
                aria-describedby='offer-description-help'
                className={`${INPUT} h-auto min-h-[80px] resize-none py-xs`}
              />
              <p id='offer-description-help' className='text-xs text-slate-500'>
                {t(`descriptionHelp`, { count: description.trim().length })}
              </p>
            </div>
          </OfferWindowColumn>

          <OfferWindowColumn>
            <OfferWindowSection title={t(`pricing`)}>
              <PriceBlock
                idPrefix='offer-price'
                valueLabel={t(`originalValue`)}
                valueHint={t(`priceMax`, { value: MAX_PRICE })}
                value={rawPrice}
                onValueChange={handlePriceChange}
                percent={discount}
                onPercentChange={setDiscount}
                originalPrice={parsedPrice > 0 ? parsedPrice : null}
                customerPrice={discountedPrice > 0 ? discountedPrice : null}
              >
                {/* What comparable bags go for - shown while the price can still change */}
                <PriceGuidance discountedPrice={discountedPrice} />
              </PriceBlock>
            </OfferWindowSection>

            {/* Quantity + Offer Type */}
            <div className='flex flex-wrap items-end gap-md'>
              <div className='space-y-xs'>
                <p className='flex items-center gap-1.5 text-xs font-semibold text-slate-700'>
                  {t(`quantity`)}
                  <span className='font-normal text-slate-500'>
                    {t(`quantityMax`, { value: MAX_QUANTITY })}
                  </span>
                </p>
                <QuantityStepper
                  value={String(quantity)}
                  onChange={setQuantityText}
                  min={1}
                  max={MAX_QUANTITY}
                  label={t(`quantity`)}
                  decreaseLabel={t(`decreaseQuantity`)}
                  increaseLabel={t(`increaseQuantity`)}
                />
              </div>

              <div className='min-w-0 flex-1 space-y-xs'>
                <label htmlFor='offer-type' className='block text-xs font-semibold text-slate-700'>
                  {t(`offerType`)}
                </label>
                <select
                  id='offer-type'
                  value={bagType}
                  onChange={e => {
                    if (isOneOffOfferType(e.target.value)) setBagType(e.target.value);
                  }}
                  className={`${INPUT} cursor-pointer`}
                >
                  {BAG_TYPE_OPTIONS.map(value => (
                    <option key={value} value={value}>
                      {t(`types.${value}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Weight per bag - optional */}
            <div className='space-y-xs'>
              <label
                htmlFor='offer-weight'
                className='flex items-center gap-1.5 text-xs font-semibold text-slate-700'
              >
                {t(`weight`)}
                <span className='font-normal text-slate-500'>{t(`weightOptional`)}</span>
              </label>
              <input
                id='offer-weight'
                type='text'
                inputMode='decimal'
                value={rawWeight}
                onChange={e => setRawWeight(e.target.value)}
                maxLength={WEIGHT_INPUT_MAX_LENGTH}
                aria-describedby='offer-weight-help'
                className={INPUT}
                placeholder={t(`weightPlaceholder`)}
              />
              <p id='offer-weight-help' className='text-xs text-slate-500'>
                {t(`weightHelp`)}
              </p>
            </div>
          </OfferWindowColumn>

          <OfferWindowColumn>
            {/* What it holds: categories, and the shop's own names */}
            <OfferItemPicker value={items} onChange={setItems} />

            {/* Pickup window */}
            <OfferWindowSection title={t(`pickupWindow`)}>
              {/* Day toggle */}
              <div className='flex gap-sm'>
                {(['today', 'tomorrow'] as const).map(d => (
                  <button
                    key={d}
                    type='button'
                    aria-pressed={pickupDay === d}
                    onClick={() => setPickupDay(d)}
                    className={cn(
                      'h-9 flex-1 rounded-md text-xs font-semibold transition-colors',
                      pickupDay === d
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                    )}
                  >
                    {t(d)}
                  </button>
                ))}
              </div>

              {/* Quick presets */}
              <div className='grid grid-cols-3 gap-xs'>
                {PICKUP_PRESETS.map(p => {
                  const active = !customOpen && pickupFrom === p.from && pickupUntil === p.until;
                  return (
                    <button
                      key={p.key}
                      type='button'
                      aria-pressed={active}
                      onClick={() => {
                        setPickupFrom(p.from);
                        setPickupUntil(p.until);
                        setCustomOpen(false);
                      }}
                      className={cn(
                        'flex min-w-0 flex-col items-center rounded-md border px-xs py-xs transition-colors',
                        active
                          ? 'border-primary bg-primary-50 text-primary-500'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-primary',
                      )}
                    >
                      <span className='text-xs font-semibold leading-none'>
                        {t(`presets.${p.key}`)}
                      </span>
                      <span className='mt-xxs text-xs tabular-nums text-slate-500'>
                        {p.from}-{p.until}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Custom range toggle */}
              <button
                type='button'
                aria-expanded={customOpen}
                onClick={() => setCustomOpen(v => !v)}
                className={cn(
                  'flex h-9 w-full items-center justify-between rounded-md border px-sm',
                  'text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-ring',
                  customOpen
                    ? 'border-primary bg-primary-50 font-semibold text-primary-500'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300',
                )}
              >
                <span>{t(`customRange`)}</span>
                <ChevronDown
                  aria-hidden='true'
                  className={cn(
                    'h-3 w-3 shrink-0 transition-transform duration-200',
                    customOpen && 'rotate-180',
                  )}
                />
              </button>

              {/* Custom From / Until selects */}
              {customOpen && (
                <div className='flex gap-sm'>
                  <div className='min-w-0 flex-1 space-y-xs'>
                    <p className='text-xs font-medium text-slate-500'>{t(`from`)}</p>
                    <select
                      value={pickupFrom}
                      aria-label={t(`fromLabel`)}
                      onChange={e => setPickupFrom(e.target.value)}
                      className={`${INPUT} cursor-pointer tabular-nums`}
                    >
                      {pickupDay === 'today' && <option value='now'>⚡ {t(`rightNow`)}</option>}
                      {getAvailableFromTimes(pickupDay).map(slot => (
                        <option key={slot} value={slot}>
                          {slot}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className='min-w-0 flex-1 space-y-xs'>
                    <p className='text-xs font-medium text-slate-500'>{t(`until`)}</p>
                    <select
                      value={pickupUntil}
                      aria-label={t(`untilLabel`)}
                      onChange={e => setPickupUntil(e.target.value)}
                      className={`${INPUT} cursor-pointer tabular-nums`}
                    >
                      {getAvailableUntilTimes(pickupFrom).map(slot => (
                        <option key={slot} value={slot}>
                          {slot === '00:00' ? t('midnight') : slot}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Live summary */}
              {pickupFrom && pickupUntil && (
                <p className='text-xs font-medium text-slate-600 tabular-nums'>
                  {t('summary', {
                    day: t(pickupDay),
                    from: pickupFrom === 'now' ? `⚡ ${tunisClockTime()}` : pickupFrom,
                    until: pickupUntil === '00:00' ? t('midnight') : pickupUntil,
                  })}
                </p>
              )}

              {/* Today warning if chosen time is in the past - not shown for 'now' */}
              {pickupDay === 'today' &&
                pickupFrom !== 'now' &&
                fromMinutesOf(pickupFrom) <= tunisNow().minutes && (
                  <p className='flex items-center gap-1.5 text-xs text-amber-700'>
                    <CircleAlert className='h-3.5 w-3.5 shrink-0' aria-hidden='true' />
                    {t(`startPassedWarning`)}
                  </p>
                )}
            </OfferWindowSection>
          </OfferWindowColumn>
        </>
      )}
    </OfferWindow>
  );
}
