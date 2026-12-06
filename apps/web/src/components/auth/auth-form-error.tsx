import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';

import { FailureReference } from '@/components/failure-reference';

/**
 * The error line under an auth form. `role="alert"` announces it the moment it
 * appears; `tabIndex={-1}` lets the form move focus to it after a failed
 * submit (see `useFocusRequest`), and the inputs it is about point at its `id`
 * through `aria-describedby`. `reference` is the server's reference for the
 * failed request (`useFailureCopy`), shown as a smaller line under the reason.
 */
export function AuthFormError({
  id,
  message,
  reference = null,
  children,
}: {
  id: string;
  message: string;
  reference?: string | null;
  children?: ReactNode;
}) {
  return (
    <div
      id={id}
      role='alert'
      tabIndex={-1}
      className='flex items-start gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-2.5 text-sm text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
    >
      <CircleAlert className='mt-xxs h-4 w-4 shrink-0' aria-hidden='true' />
      <div className='space-y-xs'>
        <p>{message}</p>
        <FailureReference reference={reference} />
        {children}
      </div>
    </div>
  );
}
