/**
 * Auth Stack Navigator
 * Handles all unauthenticated screens
 * Login, Register, Password Recovery, Email Verification, MFA
 *
 * Uses shared getAuthScreenOptions for consistent styling.
 * Login and Register draw their own top (AuthHeroLayout), so neither has a header.
 */

import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React from 'react';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/design-system/providers';
// Auth Screens
import { ForgotPasswordScreen } from '@/features/auth/screens/ForgotPasswordScreen';
import ForceChangePasswordScreen from '@/features/auth/screens/ForceChangePasswordScreen';
import { LoginScreen } from '@/features/auth/screens/LoginScreen';
import { MFAVerificationScreen } from '@/features/auth/screens/MFAVerificationScreen';
import { RegisterScreen } from '@/features/auth/screens/RegisterScreen';
import { ResetPasswordScreen } from '@/features/auth/screens/ResetPasswordScreen';
import { VerifyEmailScreen } from '@/features/auth/screens/VerifyEmailScreen';
import { VerifyPhoneScreen } from '@/features/auth/screens/VerifyPhoneScreen';
import { OnboardingScreen } from '@/features/auth/screens/OnboardingScreen';
import { useAppSelector } from '@/hooks/redux';
import { onboardingStorage } from '@/storage/onboardingStorage';

import { getAuthScreenOptions } from './headerConfig';

import type { AuthStackParamList } from './types';

interface AuthStackProps {
  /** Override the initial route. Used by RootNavigator for hard-wall screens. */
  initialRouteName?: Extract<keyof AuthStackParamList, string>;
}

const Stack = createNativeStackNavigator<AuthStackParamList>();

/**
 * Auth Stack Component
 * Navigation stack for authentication flows
 *
 * BEST PRACTICE: Static initial route + Imperative navigation
 * - initialRouteName is always 'Login' to prevent stack resets on re-renders
 * - Navigation between screens uses imperative navigation.navigate() calls
 * - Redux state provides fallback data for deep linking and session restoration
 * - This follows React Navigation official recommendations
 *
 * @see https://reactnavigation.org/docs/navigating#navigate-to-a-route-multiple-times
 */
export const AuthStack: React.FC<AuthStackProps> = ({ initialRouteName }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  // SYNCHRONOUS onboarding check - determines initial route
  // Device-level flag that persists across login/logout
  const hasSeenWelcome = onboardingStorage.hasSeenWelcome();

  // Access Redux state for fallback data (deep linking, session restoration)
  // This is NOT used for navigation logic, only for initial params
  const pendingVerificationEmail = useAppSelector(state => state.auth?.pendingVerificationEmail);

  return (
    <Stack.Navigator
      initialRouteName={initialRouteName ?? (hasSeenWelcome ? 'Login' : 'Welcome')}
      screenOptions={getAuthScreenOptions(theme)}
    >
      {/*
        Onboarding - ONLY for first-time users (device-level flag).

        One route, three pages. It used to be three routes; the pager needs
        them in a single scroll container to follow the finger. See
        features/auth/screens/OnboardingScreen.tsx.
      */}
      {!hasSeenWelcome && (
        <Stack.Screen
          name='Welcome'
          component={OnboardingScreen}
          options={{
            headerShown: false,
            title: t('navigation.welcome'),
            statusBarStyle: 'light',
            gestureEnabled: false,
          }}
        />
      )}

      {/* Login Screen */}
      <Stack.Screen
        name='Login'
        component={LoginScreen}
        // Light icons: the screen paints the brand teal in both themes, like
        // Welcome (AuthHeroLayout, DESIGN.md §19-E40). The shared auth options
        // would otherwise set dark icons, and react-native-screens applies the
        // per-screen style over anything the screen itself sets.
        options={{
          headerShown: false,
          title: t('navigation.login'),
          statusBarStyle: 'light',
        }}
      />

      {/* Register Screen */}
      <Stack.Screen
        name='Register'
        component={RegisterScreen}
        // No native header: the screen draws its own back button in the teal top
        // (AuthHeroLayout, DESIGN.md §19-E40).
        options={{ headerShown: false, title: t('navigation.register'), statusBarStyle: 'light' }}
      />

      {/* Forgot Password Screen */}
      <Stack.Screen
        name='ForgotPassword'
        component={ForgotPasswordScreen}
        options={{
          headerShown: true,
          title: t('navigation.resetPassword'),
          headerBackTitle: t('common.back'),
        }}
      />

      {/* Reset Password Screen */}
      <Stack.Screen
        name='ResetPassword'
        component={ResetPasswordScreen}
        options={{
          headerShown: true,
          title: t('resetPassword.title'),
          headerBackTitle: t('common.cancel'),
          gestureEnabled: true,
        }}
      />

      {/* Email Verification Screen */}
      <Stack.Screen
        name='VerifyEmail'
        component={VerifyEmailScreen}
        options={{
          headerShown: true,
          title: t('navigation.verifyEmail'),
          headerBackTitle: t('common.back'),
          // Prevent going back until email is verified
          gestureEnabled: false,
          headerBackVisible: false,
        }}
        // initialParams provides fallback for deep linking and session restoration
        // Normal flow: RegisterScreen calls navigation.navigate('VerifyEmail', { email: '...' })
        // Fallback: Deep link or app restart uses Redux state
        initialParams={{ email: pendingVerificationEmail ?? '' }}
      />

      {/* Phone Verification Screen */}
      <Stack.Screen
        name='VerifyPhone'
        component={VerifyPhoneScreen}
        options={{
          headerShown: true,
          title: t('navigation.verifyPhone'),
          headerBackTitle: t('common.back'),
          // Allow back navigation with confirmation
          gestureEnabled: true,
        }}
      />

      {/* MFA Verification Screen */}
      <Stack.Screen
        name='MFAVerification'
        component={MFAVerificationScreen}
        options={{
          headerShown: true,
          title: t('mfa.title'),
          headerBackTitle: t('common.back'),
          // Prevent going back during MFA flow
          gestureEnabled: false,
          headerBackVisible: false,
        }}
      />

      {/* Force Change Password Screen — hard wall for admin-created accounts */}
      <Stack.Screen
        name='ForceChangePassword'
        component={ForceChangePasswordScreen}
        options={{
          headerShown: false,
          title: t('auth.forceChangeTitle'),
          // Hard wall: no swipe-back gesture allowed
          gestureEnabled: false,
        }}
      />
    </Stack.Navigator>
  );
};
