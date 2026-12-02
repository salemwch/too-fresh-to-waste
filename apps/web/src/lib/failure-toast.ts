import { toast } from 'sonner';

import type { FailureCopy } from './use-failure-copy';

/** The toast's options: the reference as its description, or none. */
const withReference = (reference: string | null) =>
  reference === null ? undefined : { description: reference };

/**
 * A one-off error toast for a failed request: the reason, with the server's
 * reference under it when one came (`useFailureCopy`). An action that can
 * fail again and again on one page uses `actionErrorToast` instead, so its
 * errors replace each other rather than stack.
 */
export function toastFailure({ message, reference }: FailureCopy): void {
  toast.error(message, withReference(reference));
}

/**
 * An info toast for a refusal the page words as news rather than as an error
 * (someone saved a newer version first), with the server's reference under it.
 */
export function toastRefusalNotice(message: string, reference: string | null): void {
  toast.info(message, withReference(reference));
}
