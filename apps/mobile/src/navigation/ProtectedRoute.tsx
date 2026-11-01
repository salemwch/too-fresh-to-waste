/**
 * Protected Route Component
 * Wrapper for screens that require authentication and specific roles
 * Handles token expiration and role-based access control
 */

import React, { useEffect, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { useAppDispatch, useAppSelector } from '@/hooks/redux';
import { refreshTokenSafe } from '@/services/authRefresh';
import { Logger } from '@/utils/logger';

import type { UserRole } from '@/features/auth/types';

interface ProtectedRouteProps {
  children: React.ReactNode;
  requiredRoles?: UserRole[];
  fallback?: React.ReactNode;
}

const hasRenderableNode = (
  value: React.ReactNode | undefined,
): value is Exclude<React.ReactNode, null | undefined | false> =>
  value !== null && value !== undefined && value !== false;

/**
 * Protected Route Component
 *
 * Features:
 * - Automatic token refresh when token is about to expire
 * - Role-based access control
 *
 * @param children - The protected content to render
 * @param requiredRoles - Array of roles allowed to access this route (optional)
 * @param fallback - Custom fallback component for unauthorized access (optional)
 */
export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  requiredRoles,
  fallback,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useAppDispatch();

  const { isAuthenticated, isLoading, user, sessionExpiresAt, isUserSynced } = useAppSelector(
    state => state.auth,
  );

  const hasRequiredRole = (): boolean => {
    if (!requiredRoles || requiredRoles.length === 0) return true;
    if (!user) return false;
    return requiredRoles.includes(user.role);
  };

  // Effect Events (React 19.2): called only from the effects and timers below,
  // they always read the latest committed props and state, and are not effect
  // dependencies - so the effects re-run only when isAuthenticated or
  // sessionExpiresAt change, and the minute interval is created once.
  //
  // IMPORTANT: Route refresh through `refreshTokenSafe`, NOT a direct
  // `dispatch(refreshTokenAsync())`. The session middleware and axios 401
  // interceptor share a single-flight lock in `services/authRefresh.ts`;
  // dispatching the thunk directly here would run in parallel to them and
  // send a STALE refresh token right after the middleware has already
  // rotated it on the backend — producing the "Token has been revoked"
  // loop seen on app resume after long background periods.
  const checkAndRefreshToken = useEffectEvent(() => {
    if (!isAuthenticated || !sessionExpiresAt) return;

    const expiresAt = new Date(sessionExpiresAt).getTime();
    const fiveMinutes = 5 * 60 * 1000;

    if (!Number.isFinite(expiresAt) || expiresAt - Date.now() >= fiveMinutes) return;

    void refreshTokenSafe(dispatch).then(result => {
      if (result.success) {
        Logger.info('[ProtectedRoute] Token refreshed successfully');
        return;
      }

      if (result.isNetworkError === true) {
        Logger.warn('[ProtectedRoute] Token refresh failed due to network error', {
          message: result.error,
        });
        return;
      }

      Logger.error(
        '[ProtectedRoute] Token refresh failed and session will expire',
        { message: result.error },
        new Error(result.error ?? 'Unknown error'),
      );
      // A refusal ends the session on this device in authSessionMiddleware,
      // whoever asked for the refresh.
    });
  });

  useEffect(() => {
    checkAndRefreshToken();
  }, [isAuthenticated, sessionExpiresAt]);

  useEffect(() => {
    const intervalId = setInterval(() => {
      checkAndRefreshToken();
    }, 60000);

    return () => clearInterval(intervalId);
  }, []);

  // No sign-out at sessionExpiresAt: it is the access token's expiry, and an
  // expired access token is refreshed above (and by the 401 interceptor). A
  // timer here ran a server logout on every resume after 15 minutes in the
  // background, ending a session the interceptor had just refreshed. The
  // session ends when a refresh is refused (authSessionMiddleware, locally)
  // or when the user signs out.

  const renderUnauthorized = () => {
    if (hasRenderableNode(fallback)) return fallback;

    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.content}>
          <Text variant='sectionTitle' color='error' align='center' style={styles.title}>
            {t('auth.accessDeniedTitle')}
          </Text>
          <Text variant='body.large' color='secondary' align='center'>
            {t('auth.accessDeniedBody')}
          </Text>
        </View>
      </View>
    );
  };

  // A signed-in screen stays on screen while auth works (a profile save, a
  // sign-out starting): `isLoading` alone never replaces it. Signed out and
  // still resolving, the plain background shows for that moment, no spinner.
  if (!isAuthenticated) {
    return isLoading ? (
      <View style={[styles.fill, { backgroundColor: theme.colors.background }]} />
    ) : (
      renderUnauthorized()
    );
  }

  if (user?.isEmailVerified !== true && isUserSynced) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.content}>
          <Text variant='sectionTitle' color='warning' align='center' style={styles.title}>
            {t('auth.verificationRequiredTitle')}
          </Text>
          <Text variant='body.large' color='secondary' align='center'>
            {t('auth.verificationRequiredBody')}
          </Text>
        </View>
      </View>
    );
  }

  if (!hasRequiredRole()) {
    return renderUnauthorized();
  }

  return children;
};

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  content: {
    maxWidth: 400,
    width: '100%',
  },
  title: {
    marginBottom: 16,
  },
});
