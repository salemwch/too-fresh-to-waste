'use client';

import type { ReactNode } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

interface OfferWindowProps {
  open?: boolean;
  onClose: () => void;
  /** While a save runs: the window cannot be closed. */
  closeDisabled?: boolean;
  /** The close button's name, when the form has its own word for it. */
  closeLabel?: string;
  title: string;
  intro: string;
  /** Under way: the body says so to assistive technology. */
  busy?: boolean;
  /** At the start of the footer: the form's error, refusal or confirmation. */
  message?: ReactNode;
  /** At the end of the footer: the form's buttons. */
  actions: ReactNode;
  /** `Esc` before it closes the window (a form can take it back for an open part). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** The columns (`OfferWindowColumn`), or `OfferWindowSkeleton` while the form loads. */
  children: ReactNode;
}

/**
 * The offer window (DESIGN.md §13.19, owner concept F): one wide dialog of up
 * to three columns, the offer card, the price, and what the form alone asks.
 * Only the body scrolls, and only down: every column is `min-w-0`, so nothing
 * in it can widen the window. At 1280 x 650 the body fits without scrolling.
 */
export function OfferWindow({
  open = true,
  onClose,
  closeDisabled = false,
  closeLabel,
  title,
  intro,
  busy = false,
  message,
  actions,
  onEscapeKeyDown,
  children,
}: OfferWindowProps) {
  return (
    <Dialog open={open} onOpenChange={next => (next || closeDisabled ? undefined : onClose())}>
      <DialogContent
        closeDisabled={closeDisabled}
        {...(closeLabel === undefined ? {} : { closeLabel })}
        {...(onEscapeKeyDown === undefined ? {} : { onEscapeKeyDown })}
        className='flex h-dvh max-h-dvh max-w-6xl flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:rounded-lg'
      >
        <DialogHeader className='shrink-0 border-b border-slate-200 px-lg pb-sm pe-2xl pt-md text-start sm:text-start'>
          <DialogTitle className='font-heading text-lg leading-snug text-primary-500'>
            {title}
          </DialogTitle>
          <DialogDescription className='text-sm text-slate-600'>{intro}</DialogDescription>
        </DialogHeader>

        <div
          aria-busy={busy}
          className='min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-lg py-sm'
          data-offer-window-body=''
        >
          {/* The card column is as wide as the card needs (16rem), the other two share the rest. */}
          <div className='grid items-start gap-md md:grid-cols-2 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_minmax(0,1fr)]'>
            {children}
          </div>
        </div>

        <div className='flex shrink-0 flex-col gap-sm border-t border-slate-200 px-lg py-sm sm:flex-row sm:items-center'>
          <div className='min-w-0 flex-1'>{message}</div>
          <div className='flex shrink-0 justify-end gap-sm'>{actions}</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One column of the window: its parts one under the other, never wider than the column. */
export function OfferWindowColumn({ children }: Readonly<{ children: ReactNode }>) {
  return <div className='flex min-w-0 flex-col gap-sm'>{children}</div>;
}

/** A titled part of a column: the price, the week, the times. */
export function OfferWindowSection({
  title,
  children,
}: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className='min-w-0 space-y-sm rounded-lg border border-slate-200 p-md'>
      <h3 className='text-sm font-semibold text-slate-900'>{title}</h3>
      {children}
    </section>
  );
}

/**
 * The window's three columns while what the form needs is on its way (§15.3):
 * the card, the price, the rest, in the places they will take.
 */
export function OfferWindowSkeleton({ label }: Readonly<{ label: string }>) {
  return (
    <>
      <span role='status' className='sr-only'>
        {label}
      </span>
      {[['h-56', 'h-11', 'h-20'], ['h-80'], ['h-52', 'h-36']].map(blocks => (
        <div key={blocks.join()} aria-hidden='true' className='flex min-w-0 flex-col gap-sm'>
          {blocks.map(height => (
            <Skeleton key={height} className={`w-full rounded-lg ${height}`} />
          ))}
        </div>
      ))}
    </>
  );
}
