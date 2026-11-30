'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import {
  ESTABLISHMENT_SUSPENSION_KINDS,
  SUSPENSION_OPEN_ORDER_CHOICES,
  type EstablishmentSuspensionKind,
  type SuspensionOpenOrderChoice,
} from '@foodwaste/shared';
import { cn } from '@/lib/utils';

export interface SuspensionChoice {
  kind: EstablishmentSuspensionKind;
  openOrders: SuspensionOpenOrderChoice;
}

/** What the backend applies when the fields are left out. */
export const DEFAULT_SUSPENSION_CHOICE: SuspensionChoice = Object.freeze({
  kind: 'administrative',
  openOrders: 'cancel',
});

/**
 * A safety suspension always cancels the open orders: food that may not be
 * safe is not handed over. The backend refuses `safety` + `keep` with 400
 * SAFETY_SUSPENSION_CANCELS_ORDERS; this keeps the form from offering it.
 */
export function canKeepOpenOrders(kind: EstablishmentSuspensionKind): boolean {
  return kind !== 'safety';
}

/** The open-orders choice the request sends for this kind. */
export function effectiveOpenOrders(choice: SuspensionChoice): SuspensionOpenOrderChoice {
  return canKeepOpenOrders(choice.kind) ? choice.openOrders : 'cancel';
}

interface SuspensionOptionsProps {
  value: SuspensionChoice;
  onChange: (value: SuspensionChoice) => void;
  disabled?: boolean;
}

const OPTION_CLASS =
  'flex min-h-11 cursor-pointer items-start gap-sm rounded-lg border p-sm text-sm';

/**
 * The kind of a suspension and what happens to the store's open orders, shown
 * inside the suspend confirmation. Options come from the shared lists; their
 * labels are checked per member by `enum-label-coverage.test.ts` (the key
 * scanner cannot see a key built from a shared type).
 */
export function SuspensionOptions({ value, onChange, disabled }: SuspensionOptionsProps) {
  const t = useTranslations('dashboard.admin.establishments.confirmSuspend');
  const baseId = useId();
  const keepNoteId = `${baseId}-keep-note`;
  const keepAllowed = canKeepOpenOrders(value.kind);
  const openOrders = effectiveOpenOrders(value);

  return (
    <div className='mt-sm space-y-md'>
      <fieldset className='space-y-sm' disabled={disabled}>
        <legend className='mb-xs text-xs font-medium text-foreground'>{t('kindLabel')}</legend>
        {ESTABLISHMENT_SUSPENSION_KINDS.map(kind => (
          <label
            key={kind}
            className={cn(
              OPTION_CLASS,
              value.kind === kind ? 'border-primary-500 bg-primary-500/5' : 'border-border',
            )}
          >
            <input
              type='radio'
              className='mt-xxs'
              name={`${baseId}-kind`}
              value={kind}
              checked={value.kind === kind}
              onChange={() => onChange({ ...value, kind })}
            />
            <span className='flex flex-col font-medium text-foreground'>
              {t(`kindTitle.${kind}`)}
              <span className='text-xs font-normal text-muted-foreground'>
                {t(`kindHint.${kind}`)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className='space-y-sm' disabled={disabled}>
        <legend className='mb-xs text-xs font-medium text-foreground'>
          {t('openOrdersLabel')}
        </legend>
        {SUSPENSION_OPEN_ORDER_CHOICES.map(choice => {
          const unavailable = choice === 'keep' && !keepAllowed;
          return (
            <label
              key={choice}
              className={cn(
                OPTION_CLASS,
                openOrders === choice ? 'border-primary-500 bg-primary-500/5' : 'border-border',
                unavailable && 'cursor-not-allowed opacity-50',
              )}
            >
              <input
                type='radio'
                className='mt-xxs'
                name={`${baseId}-open-orders`}
                value={choice}
                checked={openOrders === choice}
                disabled={unavailable}
                aria-describedby={unavailable ? keepNoteId : undefined}
                onChange={() => onChange({ ...value, openOrders: choice })}
              />
              <span className='flex flex-col font-medium text-foreground'>
                {t(`openOrdersTitle.${choice}`)}
                <span className='text-xs font-normal text-muted-foreground'>
                  {t(`openOrdersHint.${choice}`)}
                </span>
              </span>
            </label>
          );
        })}
        {!keepAllowed && (
          <p id={keepNoteId} className='text-xs text-muted-foreground'>
            {t('safetyCancels')}
          </p>
        )}
      </fieldset>
    </div>
  );
}
