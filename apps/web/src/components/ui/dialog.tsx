'use client';

/**
 * The Dialog lives in `@foodwaste/ui`: one implementation for every screen,
 * so the two copies cannot drift (the shared one kept `right-4` and
 * `space-x-2`, which do not mirror in Arabic, after this one moved to logical
 * placement). Kept as a path so existing imports stay as they are.
 *
 * `DialogContent` is wrapped here for one reason: the shared one names its
 * close button "Close" in English, and only the app knows the page language.
 * Every web dialog imports it from this path (`dialog-imports.ratchet.test.ts`).
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { DialogContent as SharedDialogContent } from '@foodwaste/ui';

export {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@foodwaste/ui';

type DialogContentProps = React.ComponentPropsWithoutRef<typeof SharedDialogContent>;

/**
 * The shared dialog, its close button named in the page language. `dialog` is
 * its own one-key namespace so a layout can send it without all of `common`.
 */
export const DialogContent = React.forwardRef<
  React.ElementRef<typeof SharedDialogContent>,
  DialogContentProps
>(({ closeLabel, ...props }, ref) => {
  const t = useTranslations('dialog');
  // A caller's own label wins; `t` runs only when there is none.
  return <SharedDialogContent ref={ref} closeLabel={closeLabel ?? t('close')} {...props} />;
});
DialogContent.displayName = 'DialogContent';
