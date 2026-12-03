'use client';

/**
 * The Sheet lives in `@foodwaste/ui`. `SheetContent` is wrapped here, as the
 * dialog's is (`ui/dialog.tsx`), for one reason: the shared one names its
 * close button "Close" in English, and only the app knows the page language.
 * Every web sheet imports it from this path (`dialog-imports.ratchet.test.ts`).
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { SheetContent as SharedSheetContent } from '@foodwaste/ui';

export {
  Sheet,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@foodwaste/ui';

type SheetContentProps = React.ComponentPropsWithoutRef<typeof SharedSheetContent>;

/** The shared sheet, its close button named in the page language (`dialog.close`). */
export const SheetContent = React.forwardRef<
  React.ElementRef<typeof SharedSheetContent>,
  SheetContentProps
>(({ closeLabel, ...props }, ref) => {
  const t = useTranslations('dialog');
  // A caller's own label wins; `t` runs only when there is none.
  return <SharedSheetContent ref={ref} closeLabel={closeLabel ?? t('close')} {...props} />;
});
SheetContent.displayName = 'SheetContent';
