'use client';

import { Suspense, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { UserRole } from '@foodwaste/shared';
import { CircleX } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { useAuthStore } from '@/lib/auth';
import { authService } from '@/services/auth.service';

/**
 * /email-verified
 *
 * Reached via 302 redirect from the backend after it verifies the email
 * and sets HttpOnly auth cookies. The URL carries only ?status=success|error —
 * no PII, no tokens. We immediately render a dashboard-shaped skeleton,
 * silently fetch /auth/me, then push to the correct dashboard by role.
 */

function roleDashboardPath(role: UserRole | undefined, locale: string): string {
  switch (role) {
    case UserRole.ADMIN:
    case UserRole.MODERATOR:
      return `/${locale}/admin/dashboard`;
    case UserRole.MERCHANT:
      return `/${locale}/merchant/dashboard`;
    default:
      return `/${locale}`;
  }
}

function DashboardSkeleton() {
  return (
    <div className='fixed inset-0 z-50 flex bg-background'>
      {/* Sidebar */}
      <aside className='hidden w-64 shrink-0 border-r border-border bg-card p-lg lg:block'>
        <div className='mb-2xl h-8 w-32 animate-pulse rounded-md bg-muted' />
        <div className='space-y-sm'>
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className='h-9 w-full animate-pulse rounded-md bg-muted' />
          ))}
        </div>
      </aside>

      {/* Main */}
      <main className='flex-1 overflow-hidden p-lg sm:p-2xl lg:p-4xl'>
        {/* Top bar */}
        <div className='mb-2xl flex items-center justify-between'>
          <div className='space-y-sm'>
            <div className='h-7 w-48 animate-pulse rounded-md bg-muted' />
            <div className='h-4 w-64 animate-pulse rounded-md bg-muted/60' />
          </div>
          <div className='h-10 w-10 animate-pulse rounded-full bg-muted' />
        </div>

        {/* Stat cards */}
        <div className='mb-2xl grid grid-cols-1 gap-lg sm:grid-cols-2 lg:grid-cols-4'>
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className='h-28 animate-pulse rounded-xl border border-border bg-card p-lg'
            />
          ))}
        </div>

        {/* Content blocks */}
        <div className='grid grid-cols-1 gap-lg lg:grid-cols-3'>
          <div className='h-80 animate-pulse rounded-xl border border-border bg-card lg:col-span-2' />
          <div className='h-80 animate-pulse rounded-xl border border-border bg-card' />
        </div>
      </main>
    </div>
  );
}

function EmailVerifiedInner() {
  const t = useTranslations('auth');
  const router = useRouter();
  const locale = useLocale();
  const searchParams = useSearchParams();
  const status = searchParams.get('status');

  const setUser = useAuthStore(s => s.setUser);
  const setAuthenticated = useAuthStore(s => s.setAuthenticated);

  // Only the backend's own verdict shows the failure card; see the catch below.
  const errored = status === 'error';
  const ranRef = useRef(false);

  useEffect(() => {
    if (status === 'error' || ranRef.current) return;
    ranRef.current = true;

    (async () => {
      try {
        // Backend has just set HttpOnly cookies — /auth/me is the source of truth.
        const response = await authService.getProfile();
        const user = response.data.data;
        setUser(user);
        setAuthenticated(true);
        router.replace(roleDashboardPath(user?.role, locale));
      } catch {
        // The backend verified the email before sending the user here; only
        // the session it opened could not be read (a cookie that never landed,
        // a refresh refused). Saying "verification failed" would be false, so
        // send them to sign in, told that the email is verified.
        router.replace(`/${locale}/login?reason=verified`);
      }
    })();
  }, [status, router, locale, setUser, setAuthenticated]);

  if (errored) {
    // A <main> of its own, like the skeleton's: the (auth) layout draws none.
    return (
      <main className='fixed inset-0 z-50 flex items-center justify-center bg-background px-lg'>
        <div className='w-full max-w-md rounded-2xl border border-border bg-card p-4xl text-center shadow-lg'>
          <div className='mx-auto mb-lg flex h-16 w-16 items-center justify-center rounded-full bg-red-100'>
            <CircleX className='h-8 w-8 text-red-600' aria-hidden='true' />
          </div>
          <h1 className='mb-sm text-2xl font-semibold text-foreground'>{t('verifyFailedTitle')}</h1>
          <p className='mb-2xl text-sm text-muted-foreground'>{t('verifyError')}</p>
          <Link
            href='/login'
            className='inline-flex items-center justify-center text-sm font-medium text-primary hover:underline'
          >
            {t('backToLogin')}
          </Link>
        </div>
      </main>
    );
  }

  return <DashboardSkeleton />;
}

export default function EmailVerifiedPage() {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <EmailVerifiedInner />
    </Suspense>
  );
}
