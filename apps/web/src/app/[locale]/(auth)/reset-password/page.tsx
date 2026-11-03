'use client';

import { Suspense } from 'react';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { AuthSplitFallback } from '@/components/auth/auth-split-layout';

/*
 * The fallback has the page's shape (the full-screen split layout), not the
 * centred card it used to be, so nothing jumps when the token has been read.
 */
export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<AuthSplitFallback />}>
      <ResetPasswordForm />
    </Suspense>
  );
}
