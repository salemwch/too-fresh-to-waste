import type { MutationMeta } from '@tanstack/react-query';

/**
 * `meta` for a mutation whose caller shows its own failure message: the
 * app's mutation cache still logs the failure but skips ErrorHandler, whose
 * generic toast would be a second one for the same failure.
 */
export const OWN_ERROR_UI_META = { ownErrorUi: true } as const satisfies MutationMeta;

/** Whether a mutation's `meta` says its caller shows its own failure message. */
export const showsOwnErrorUi = (meta: MutationMeta | undefined): boolean =>
  meta?.['ownErrorUi'] === true;
