'use client';

import dynamic from 'next/dynamic';

import { GOOGLE_BUTTON_SLOT_CLASS } from './google-sign-in-config';

/**
 * Google's button, loaded after the page. Google's own script loads after the
 * page anyway (`afterInteractive`), so its loader is not first-paint code: on
 * the login and sign-up pages it was 30 KB of initial JS. The placeholder
 * holds the button's height.
 */
export const LazyGoogleSignInButton = dynamic(
  () => import('./google-sign-in-button').then(module => module.GoogleSignInButton),
  { ssr: false, loading: () => <div className={GOOGLE_BUTTON_SLOT_CLASS} aria-hidden='true' /> },
);
