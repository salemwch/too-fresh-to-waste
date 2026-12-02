'use client';

import { useEffect } from 'react';
import { useRedirectRouter } from '@/i18n/routing';
import { useAuthStore } from '@/lib/auth';
import { type UserRole } from '@foodwaste/shared';

interface RoleGuardProps {
  allowedRoles: UserRole[];
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

export function RoleGuard({ allowedRoles, children, fallback }: RoleGuardProps) {
  const { user, isAuthenticated, isLoading } = useAuthStore();
  const router = useRedirectRouter();

  const hasAccess = isAuthenticated && user && allowedRoles.includes(user.role);

  useEffect(() => {
    if (!isLoading && isAuthenticated && !hasAccess) {
      // Authenticated but wrong role — redirect to appropriate dashboard
      router.replace('/');
    }
  }, [isLoading, isAuthenticated, hasAccess, router]);

  if (isLoading) {
    return null;
  }

  if (!hasAccess) {
    return fallback ? <>{fallback}</> : null;
  }

  return <>{children}</>;
}
