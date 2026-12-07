'use client';

import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';

/**
 * No Suspense boundary: the form never reads the URL, so nothing here bails
 * out of server rendering and the whole page is in the server HTML.
 */
export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
