'use client';

import { ResetPasswordForm } from '@/components/auth/reset-password-form';

/*
 * No Suspense around the page: only the form's token check reads the URL, in
 * a boundary of its own, so the layout, the hero and the form are in the
 * server HTML (web-performance finding 20).
 */
export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
