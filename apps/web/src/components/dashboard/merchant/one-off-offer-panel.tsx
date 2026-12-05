'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import {
  X,
  Minus,
  Plus,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  ImagePlus,
  Flame,
  Lock,
} from 'lucide-react';
import { formatOfferWeight, OFFER_WEIGHT_KG } from '@foodwaste/shared';
import { cn } from '@foodwaste/ui';
import { FailureReference } from '@/components/failure-reference';
import { useMyEstablishment, useCreateOneOffOffer } from '@/hooks/use-merchant-dashboard';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type { CreateOneOffOfferPayload, MyEstablishment, OfferBagType } from '@/types/dashboard';
import { parseWeightInput, WEIGHT_INPUT_MAX_LENGTH } from './offer-weight';
import { shopPublishBlock, type ShopPublishBlock } from './shop-publish-block';
import { PriceGuidance } from './price-guidance';
import { OfferItemPicker, type OfferItem } from './offer-item-picker';
import { UNTIL_TIMES, availableFromTimes } from './reactivate-window';
import { TUNIS_TIME_ZONE, clockTime, tunisNow, tunisWallTime } from '@/lib/tunis-clock';
import { MISSING_VALUE } from '@/lib/format';

// ─── Constants ────────────────────────────────────────────────────────────────

const MIN_DISCOUNT_PCT = 40;
/** Matches @MinLength(20) on the backend CreateOfferDto. */
const MIN_DESCRIPTION_CHARS = 20;
/** Matches @MinLength(5) on the backend CreateOfferDto title. */
const MIN_TITLE_CHARS = 5;
const MAX_QUANTITY = 100;
const MAX_PRICE = 100;
const DISCOUNT_OPTIONS = [40, 50, 60, 70, 80, 90] as const;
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
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState('');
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
  const discountedPrice = parsedPrice > 0 ? parsedPrice * (1 - discount / 100) : 0;
  const saving = parsedPrice - discountedPrice;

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

  // ── Body scroll lock ─────────────────────────────────────────────────────
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);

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
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (customOpen) {
        setCustomOpen(false);
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, customOpen, onClose]);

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
      setImageFile(null);
      setImagePreview('');
      setErrorMsg('');
      setErrorRef(null);
      setSuccessMsg('');
    }
  }

  // ── Handlers ─────────────────────────────────────────────────────────────
  const decrement = useCallback(() => setQuantity(q => Math.max(1, q - 1)), []);
  const increment = useCallback(() => setQuantity(q => Math.min(MAX_QUANTITY, q + 1)), []);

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

  const handleImageChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageFile(file);
    const reader = new FileReader();
    reader.onload = ev => setImagePreview(ev.target?.result as string);
    reader.readAsDataURL(file);
    // Reset the input so the same file can be re-selected after removal
    e.target.value = '';
  }, []);

  const removeImage = useCallback(() => {
    setImageFile(null);
    setImagePreview('');
  }, []);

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
          discountedPrice: Number.parseFloat(discountedPrice.toFixed(3)),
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

  // ── Portal guard ─────────────────────────────────────────────────────────
  if (typeof document === 'undefined') return null;

  // ── Render ───────────────────────────────────────────────────────────────
  return createPortal(
    <React.Fragment key='one-off-offer-panel'>
      {/* Backdrop */}
      <div
        aria-hidden='true'
        className={cn(
          'fixed inset-0 z-[100] bg-black/40 backdrop-blur-[2px]',
          'transition-opacity duration-300',
          open ? 'opacity-100' : 'opacity-0 pointer-events-none',
        )}
        onClick={onClose}
      />

      {/* Slide panel */}
      <div
        role='dialog'
        aria-modal='true'
        aria-label={t(`title`)}
        className={cn(
          'fixed right-0 top-0 z-[101] h-full w-full max-w-[440px]',
          'bg-white shadow-2xl flex flex-col',
          'transition-transform duration-300 ease-in-out',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        {/* ── Header ── */}
        <div className='flex items-center justify-between px-xl py-lg border-b border-slate-100 shrink-0'>
          <div>
            <h2 className='font-display text-[15px] font-bold tracking-tight text-slate-900'>
              {t(`title`)}
            </h2>
            <p className='text-[11px] text-slate-400 mt-xxs leading-none'>{t(`subtitle`)}</p>
          </div>
          <button
            type='button'
            onClick={onClose}
            aria-label={t(`close`)}
            className='rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors'
          >
            <X className='h-5 w-5' />
          </button>
        </div>

        {/* ── Scrollable body ── */}
        <div className='flex-1 overflow-y-auto px-lg py-lg space-y-lg'>
          {/* Item Name */}
          <div className='space-y-xs'>
            <label htmlFor='offer-title' className='block text-xs font-semibold text-slate-700'>
              {t(`itemName`)}
            </label>
            <input
              id='offer-title'
              type='text'
              value={title}
              onChange={e => setTitle(e.target.value)}
              maxLength={100}
              className='w-full rounded-lg border border-slate-200 bg-slate-50 px-md py-sm text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors'
              placeholder={t(`itemNamePlaceholder`)}
            />
          </div>

          {/* Description - pre-written per type, the merchant's to change */}
          <div className='space-y-xs'>
            <div className='flex items-center justify-between'>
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
                  className='text-[11px] font-medium text-primary hover:underline'
                >
                  {t(`resetSuggestion`)}
                </button>
              )}
            </div>
            <textarea
              id='offer-description'
              value={description}
              onChange={e => {
                setDescription(e.target.value);
                setDescriptionTouched(true);
              }}
              rows={4}
              maxLength={500}
              className='w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-md py-sm text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors'
            />
            <p className='text-[11px] text-slate-400'>
              {t(`descriptionHelp`, { count: description.trim().length })}
            </p>
          </div>

          {/* What it holds: categories, and the shop's own names */}
          <OfferItemPicker value={items} onChange={setItems} />

          {/* Quantity + Offer Type */}
          <div className='flex items-end gap-md'>
            {/* Quantity */}
            <div className='space-y-xs'>
              <label className='flex items-center gap-1.5 text-xs font-semibold text-slate-700'>
                {t(`quantity`)}
                <span className='text-[11px] font-normal text-slate-400'>
                  {t(`quantityMax`, { value: MAX_QUANTITY })}
                </span>
              </label>
              <div className='flex items-center gap-1.5'>
                <button
                  type='button'
                  onClick={decrement}
                  disabled={quantity <= 1}
                  aria-label={t(`decreaseQuantity`)}
                  className='flex h-12 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors'
                >
                  <Minus className='h-3 w-3' />
                </button>

                <input
                  type='number'
                  min={1}
                  max={MAX_QUANTITY}
                  value={quantity}
                  aria-label={t(`quantity`)}
                  onChange={e => {
                    const v = Number.parseInt(e.target.value, 10);
                    if (!Number.isNaN(v)) setQuantity(Math.min(MAX_QUANTITY, Math.max(1, v)));
                  }}
                  className='h-7 w-12 rounded-md border border-slate-200 bg-white text-center text-xs font-bold tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none'
                />

                <button
                  type='button'
                  onClick={increment}
                  disabled={quantity >= MAX_QUANTITY}
                  aria-label={t(`increaseQuantity`)}
                  className='flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors'
                >
                  <Plus className='h-3 w-3' />
                </button>
              </div>
            </div>

            {/* Offer Type */}
            <div className='flex-1 space-y-xs'>
              <label htmlFor='offer-type' className='block text-xs font-semibold text-slate-700'>
                {t(`offerType`)}
              </label>
              <select
                id='offer-type'
                value={bagType}
                onChange={e => {
                  if (isOneOffOfferType(e.target.value)) setBagType(e.target.value);
                }}
                className='h-7 w-full rounded-md border border-slate-200 bg-slate-50 px-sm text-[11px] text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors cursor-pointer'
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
              <span className='text-[11px] font-normal text-slate-400'>{t(`weightOptional`)}</span>
            </label>
            <input
              id='offer-weight'
              type='text'
              inputMode='decimal'
              value={rawWeight}
              onChange={e => setRawWeight(e.target.value)}
              maxLength={WEIGHT_INPUT_MAX_LENGTH}
              aria-describedby='offer-weight-help'
              className='w-full rounded-lg border border-slate-200 bg-slate-50 px-md py-sm text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors'
              placeholder={t(`weightPlaceholder`)}
            />
            <p id='offer-weight-help' className='text-[11px] text-slate-400'>
              {t(`weightHelp`)}
            </p>
          </div>

          {/* Divider */}
          <div className='border-t border-slate-100' />

          {/* Pricing */}
          <div className='space-y-md'>
            <p className='text-xs font-semibold text-slate-700'>{t(`pricing`)}</p>

            {/* Original value */}
            <div className='space-y-xs'>
              <div className='flex items-center justify-between'>
                <p className='text-[11px] text-slate-400'>{t(`originalValue`)}</p>
                <p className='text-[10px] text-slate-400'>{t(`priceMax`, { value: MAX_PRICE })}</p>
              </div>
              <div className='flex gap-xs'>
                <span className='flex h-7 items-center rounded-md border border-slate-200 bg-slate-100 px-sm text-[11px] font-semibold text-slate-500 shrink-0 select-none'>
                  TND
                </span>
                <input
                  type='text'
                  inputMode='decimal'
                  value={rawPrice}
                  onChange={handlePriceChange}
                  className='h-7 flex-1 rounded-md border border-slate-200 bg-slate-50 px-sm text-[11px] text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors'
                  placeholder='10.000'
                />
              </div>
            </div>

            {/* Discount pills */}
            <div className='space-y-xs'>
              <p className='text-xs text-slate-400'>{t(`discount`, { min: MIN_DISCOUNT_PCT })}</p>
              <div className='grid grid-cols-7 gap-xs'>
                {DISCOUNT_OPTIONS.map(pct => (
                  <button
                    key={pct}
                    type='button'
                    onClick={() => setDiscount(pct)}
                    className={cn(
                      'relative h-7 rounded-md border text-[11px] font-semibold transition-all',
                      discount === pct
                        ? 'border-primary bg-primary text-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-primary/40 hover:bg-primary/5',
                    )}
                  >
                    {pct >= 70 && (
                      <Flame className='absolute -top-sm left-1/2 -translate-x-1/2 h-3.5 w-3.5 text-orange-500' />
                    )}
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Customer pays */}
            <div className='space-y-xs'>
              <p className='text-[11px] text-slate-400'>{t(`customerPays`)}</p>
              <div className='flex gap-xs'>
                <div
                  className={cn(
                    'flex-1 h-7 rounded-md border flex items-center px-sm',
                    discountedPrice > 0
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-slate-200 bg-slate-50',
                  )}
                >
                  <span
                    className={cn(
                      'text-[11px] font-bold tabular-nums',
                      discountedPrice > 0 ? 'text-emerald-700' : 'text-slate-400',
                    )}
                  >
                    {discountedPrice > 0 ? discountedPrice.toFixed(3) : MISSING_VALUE}
                  </span>
                </div>
                <span className='flex h-7 items-center rounded-md border border-slate-200 bg-slate-100 px-sm text-[11px] font-semibold text-slate-500 shrink-0 select-none'>
                  TND
                </span>
              </div>
              {parsedPrice > 0 && discountedPrice > 0 && (
                <p className='text-[11px] font-medium text-emerald-600'>
                  {t(`customerSaves`, { amount: saving.toFixed(3), percent: discount })}
                </p>
              )}
            </div>

            {/* What comparable bags go for - shown while the price can still change */}
            {open && <PriceGuidance discountedPrice={discountedPrice} />}
          </div>

          {/* Divider */}
          <div className='border-t border-slate-100' />

          {/* Pickup window */}
          <div className='space-y-2.5'>
            <p className='text-xs font-semibold text-slate-700'>{t(`pickupWindow`)}</p>

            {/* Day toggle */}
            <div className='flex gap-sm'>
              {(['today', 'tomorrow'] as const).map(d => (
                <button
                  key={d}
                  type='button'
                  onClick={() => setPickupDay(d)}
                  className={cn(
                    'flex-1 rounded-lg py-1.5 text-xs font-semibold transition-all',
                    pickupDay === d
                      ? 'bg-primary text-white shadow-sm'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                  )}
                >
                  {t(d)}
                </button>
              ))}
            </div>

            {/* Quick presets */}
            <div className='flex gap-1.5'>
              {PICKUP_PRESETS.map(p => {
                const active = !customOpen && pickupFrom === p.from && pickupUntil === p.until;
                return (
                  <button
                    key={p.key}
                    type='button'
                    onClick={() => {
                      setPickupFrom(p.from);
                      setPickupUntil(p.until);
                      setCustomOpen(false);
                    }}
                    className={cn(
                      'flex-1 flex flex-col items-center rounded-lg border py-1.5 px-xs transition-all',
                      active
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-primary/40 hover:bg-primary/5',
                    )}
                  >
                    <span className='text-[11px] font-semibold leading-none'>
                      {t(`presets.${p.key}`)}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] mt-xxs tabular-nums',
                        active ? 'text-primary/70' : 'text-slate-400',
                      )}
                    >
                      {p.from}–{p.until}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Custom range toggle */}
            <button
              type='button'
              onClick={() => setCustomOpen(v => !v)}
              className={cn(
                'w-full flex items-center justify-between h-7 rounded-md border px-2.5',
                'text-[11px] transition-colors focus:outline-none focus:ring-2 focus:ring-primary/30',
                customOpen
                  ? 'border-primary bg-primary/5 text-primary font-semibold'
                  : 'border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300',
              )}
            >
              <span>{t(`customRange`)}</span>
              <ChevronDown
                className={cn(
                  'h-3 w-3 shrink-0 transition-transform duration-200',
                  customOpen && 'rotate-180',
                )}
              />
            </button>

            {/* Custom From / Until selects */}
            {customOpen && (
              <div className='flex gap-sm animate-in slide-in-from-top-1 duration-150'>
                <div className='flex-1 space-y-xs'>
                  <p className='text-[10px] font-medium text-slate-500'>{t(`from`)}</p>
                  <select
                    value={pickupFrom}
                    aria-label={t(`fromLabel`)}
                    onChange={e => setPickupFrom(e.target.value)}
                    className='h-7 w-full rounded-md border border-slate-200 bg-slate-50 px-sm text-[11px] text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors cursor-pointer'
                  >
                    {pickupDay === 'today' && <option value='now'>⚡ {t(`rightNow`)}</option>}
                    {getAvailableFromTimes(pickupDay).map(slot => (
                      <option key={slot} value={slot}>
                        {slot}
                      </option>
                    ))}
                  </select>
                </div>
                <div className='flex-1 space-y-xs'>
                  <p className='text-[10px] font-medium text-slate-500'>{t(`until`)}</p>
                  <select
                    value={pickupUntil}
                    aria-label={t(`untilLabel`)}
                    onChange={e => setPickupUntil(e.target.value)}
                    className='h-7 w-full rounded-md border border-slate-200 bg-slate-50 px-sm text-[11px] text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors cursor-pointer'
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
              <p className='text-[11px] font-medium text-slate-600 tabular-nums'>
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
              (() => {
                return fromMinutesOf(pickupFrom) <= tunisNow().minutes;
              })() && (
                <p className='flex items-center gap-1.5 text-[11px] text-amber-600'>
                  <CircleAlert className='h-3.5 w-3.5 shrink-0' />
                  {t(`startPassedWarning`)}
                </p>
              )}
          </div>

          {/* Divider */}
          <div className='border-t border-slate-100' />

          {/* Offer Image */}
          <div className='space-y-xs'>
            <div className='flex items-center justify-between'>
              <p className='text-xs font-semibold text-slate-700'>{t(`offerImage`)}</p>
              <span className='text-[11px] text-slate-400'>{t(`imageFormats`)}</span>
            </div>

            {imagePreview ? (
              <div className='relative rounded-lg overflow-hidden border border-slate-200'>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imagePreview}
                  alt={t(`imagePreviewAlt`)}
                  className='w-full h-28 object-cover'
                />
                <button
                  type='button'
                  onClick={removeImage}
                  aria-label={t(`removeImage`)}
                  className='absolute top-1.5 right-1.5 rounded-full bg-black/50 p-xs text-white hover:bg-black/70 transition-colors'
                >
                  <X className='h-3 w-3' />
                </button>
                <p className='absolute bottom-0 left-0 right-0 bg-black/40 px-sm py-xs text-[10px] text-white truncate'>
                  {imageFile?.name}
                </p>
              </div>
            ) : (
              <label className='flex flex-col items-center justify-center gap-1.5 h-20 rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 cursor-pointer hover:border-primary/50 hover:bg-primary/5 transition-colors'>
                <ImagePlus className='h-5 w-5 text-slate-400' />
                <span className='text-xs text-slate-400'>{t(`uploadCta`)}</span>
                <input
                  type='file'
                  accept='image/jpeg,image/png,image/webp'
                  className='sr-only'
                  onChange={handleImageChange}
                />
              </label>
            )}
          </div>

          {/* Establishment warnings */}
          {estLoading && (
            <p className='text-xs text-slate-400 animate-pulse'>{t(`loadingEstablishment`)}</p>
          )}
          {!estLoading && !establishment && (
            <div className='flex items-center gap-sm rounded-lg bg-amber-50 border border-amber-200 px-md py-sm'>
              <CircleAlert className='h-4 w-4 text-amber-500 shrink-0' />
              <p className='text-xs text-amber-700'>{t(`noEstablishment`)}</p>
            </div>
          )}

          {/* Feedback */}
          {errorMsg && (
            <div
              role='alert'
              className='flex items-start gap-sm rounded-lg bg-red-50 border border-red-200 px-md py-2.5'
            >
              <CircleAlert className='h-4 w-4 text-red-500 mt-xxs shrink-0' />
              <div className='space-y-xs'>
                <p className='text-xs text-red-700'>{errorMsg}</p>
                <FailureReference reference={errorRef} />
              </div>
            </div>
          )}
          {successMsg && (
            <div className='flex items-center gap-sm rounded-lg bg-emerald-50 border border-emerald-200 px-md py-2.5'>
              <CircleCheck className='h-4 w-4 text-emerald-500 shrink-0' />
              <p className='text-xs font-medium text-emerald-700'>{successMsg}</p>
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div className='border-t border-slate-100 px-xl py-lg shrink-0 bg-white space-y-sm'>
          {blockedReason && (
            <p className='flex items-start gap-1.5 text-[11px] text-amber-700'>
              <Lock className='h-3.5 w-3.5 shrink-0 mt-xxs' aria-hidden='true' />
              {blockedReason}
            </p>
          )}
          <div className='flex gap-sm'>
            <button
              type='button'
              onClick={saveDraft}
              disabled={!canSaveDraft}
              className={cn(
                'flex-1 rounded-xl py-md text-sm font-bold tracking-wide',
                'border border-slate-200 bg-white text-slate-700',
                'hover:bg-slate-50 active:scale-[0.98]',
                'transition-all duration-150',
                'disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100',
              )}
            >
              {pendingAction === 'draft' ? (
                <span className='flex items-center justify-center gap-sm'>
                  <Flame className='h-4 w-4 animate-spin' aria-hidden='true' />
                  {t(`savingDraft`)}
                </span>
              ) : (
                t(`saveDraft`)
              )}
            </button>
            <button
              type='button'
              onClick={publishNow}
              disabled={!canPublishNow}
              className={cn(
                'flex-1 rounded-xl py-md text-sm font-bold tracking-wide',
                'bg-primary text-white shadow-sm',
                'hover:opacity-90 active:scale-[0.98]',
                'transition-all duration-150',
                'disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100',
              )}
            >
              {pendingAction === 'publish' ? (
                <span className='flex items-center justify-center gap-sm'>
                  <Flame className='h-4 w-4 animate-spin' aria-hidden='true' />
                  {t(`publishing`)}
                </span>
              ) : (
                t(`publishNow`)
              )}
            </button>
          </div>
        </div>
      </div>
    </React.Fragment>,
    document.body,
  );
}
