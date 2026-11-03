'use client';

import { Suspense } from 'react';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';
import { AuthSplitFallback } from '@/components/auth/auth-split-layout';

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={<AuthSplitFallback />}>
      <ForgotPasswordForm />
    </Suspense>
  );
}
