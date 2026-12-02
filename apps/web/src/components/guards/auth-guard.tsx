'use client';

import { useEffect } from 'react';
import { useRedirectRouter } from '@/i18n/routing';
import { useAuthStore } from '@/lib/auth';
import { Skeleton } from '@foodwaste/ui';

import { SessionUnreachable } from './session-unreachable';

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, isLoggingOut, sessionEndReason, isUnreachable } =
    useAuthStore();
  const router = useRedirectRouter();

  useEffect(() => {
    // Skip redirect during logout — the logout handler owns that navigation.
    // Everything else that ends a session (a refresh that cannot succeed, a
    // disabled account) only clears the store, and this is where a protected
    // page answers it. Public pages have no guard, so their visitors stay put.
    // Not when the check could not reach the server: that says nothing about
    // the session, and the panel below retries instead (no login bounce).
    if (!isLoading && !isAuthenticated && !isLoggingOut && !isUnreachable) {
      // The page as the browser has it (`/fr/merchant/...`), so sign-in lands back on it in
      // the same language. The router adds the language to the login path itself.
      const callbackUrl = encodeURIComponent(window.location.pathname);
      // The login page tells the user why: an expired session or a disabled account.
      const reason = sessionEndReason ? `&reason=${sessionEndReason}` : '';
      router.replace(`/login?callbackUrl=${callbackUrl}${reason}`);
    }
  }, [isAuthenticated, isLoading, isLoggingOut, isUnreachable, sessionEndReason, router]);

  if (isLoading) {
    return (
      <div className='flex h-screen overflow-hidden bg-background'>
        {/* Sidebar skeleton */}
        <div className='hidden lg:flex w-56 shrink-0 flex-col gap-sm border-r bg-card p-lg'>
          <Skeleton className='mb-lg h-8 w-36' />
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className='h-9 w-full rounded-md' />
          ))}
        </div>
        {/* Main area */}
        <div className='flex flex-1 flex-col overflow-hidden'>
          {/* Header */}
          <div className='flex h-14 shrink-0 items-center gap-md border-b bg-card px-lg'>
            <Skeleton className='h-7 w-7 rounded-md lg:hidden' />
            <Skeleton className='h-5 w-40' />
            <div className='ms-auto flex items-center gap-md'>
              <Skeleton className='h-8 w-8 rounded-full' />
            </div>
          </div>
          {/* Content */}
          <div className='flex-1 space-y-lg p-lg lg:p-[70px]'>
            <Skeleton className='h-6 w-40' />
            <Skeleton className='h-4 w-64' />
            <Skeleton className='mt-sm h-36 w-full max-w-md rounded-lg' />
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated && isUnreachable && !isLoggingOut) {
    return <SessionUnreachable />;
  }

  // During logout, keep rendering children until navigation completes.
  // Returning null here causes a blank page because store.logout() fires
  // before window.location.replace() unloads the page.
  if (!isAuthenticated && !isLoggingOut) {
    return null;
  }

  return <>{children}</>;
}
