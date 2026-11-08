'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { useLocale, useTranslations } from 'next-intl';

import { authService } from '@/services/auth.service';
import type { GoogleButtonConfiguration } from '@/types/google-identity';

/**
 * Sign In With Google, Google's own button (Google Identity Services).
 *
 * - Pop-up mode, not FedCM: the button's FedCM mode is opt-in and the site's
 *   Permissions-Policy blocks FedCM on purpose (next.config.js, 6f04aa14).
 * - Every mount asks the API for a fresh nonce (`GET /auth/google/nonce`). The
 *   API keeps it single-use in Redis and in an HttpOnly cookie, and Google
 *   writes it into the ID token, so a leaked token cannot be replayed. A
 *   credential is therefore good for one submit: to get another one (expired
 *   or refused token), remount the button (change its `key`).
 * - The ID token goes to `onCredential` and nowhere else. It is never stored.
 *
 * Renders nothing when `NEXT_PUBLIC_GOOGLE_CLIENT_ID` is not set, so a
 * deployment without it shows the email path alone.
 */

const GSI_SRC = 'https://accounts.google.com/gsi/client';
/** Google's maximum button width. */
const MAX_BUTTON_WIDTH = 400;
/** Google's large button is 40px tall; the slot holds it so nothing jumps. */
const BUTTON_SLOT_CLASS = 'min-h-[40px] w-full';

/** Inlined by Next at build time; read per call so tests can set it. */
function googleClientId(): string {
  return process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? '';
}

export function isGoogleSignInConfigured(): boolean {
  return googleClientId().length > 0;
}

interface GoogleSignInButtonProps {
  onCredential: (idToken: string) => void;
  text?: NonNullable<GoogleButtonConfiguration['text']>;
}

type LoadState = 'loading' | 'ready' | 'failed';

export function GoogleSignInButton({
  onCredential,
  text = 'continue_with',
}: GoogleSignInButtonProps) {
  const t = useTranslations('common.google');
  const locale = useLocale();
  const slotRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LoadState>('loading');
  // The latest handler without re-running the setup when the parent re-renders.
  const onCredentialRef = useRef(onCredential);
  useEffect(() => {
    onCredentialRef.current = onCredential;
  }, [onCredential]);
  // Set once per mount: a re-render must not ask for a second nonce, which
  // would overwrite the cookie the first credential depends on.
  const setUpRef = useRef(false);
  useEffect(() => () => void (setUpRef.current = false), []);

  const setUp = useCallback(async () => {
    const gsi = window.google?.accounts.id;
    const slot = slotRef.current;
    if (!gsi || !slot || setUpRef.current) return;
    setUpRef.current = true;
    try {
      const response = await authService.getGoogleNonce();
      // Unmounted while the nonce was on its way.
      if (!slotRef.current) return;
      gsi.initialize({
        client_id: googleClientId(),
        nonce: response.data.data.nonce,
        ux_mode: 'popup',
        auto_select: false,
        use_fedcm_for_button: false,
        callback: ({ credential }) => onCredentialRef.current(credential),
      });
      gsi.renderButton(slot, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text,
        logo_alignment: 'center',
        width: Math.min(slot.clientWidth || MAX_BUTTON_WIDTH, MAX_BUTTON_WIDTH),
        locale,
      });
      setState('ready');
    } catch {
      setUpRef.current = false;
      setState('failed');
    }
  }, [locale, text]);

  if (!isGoogleSignInConfigured()) return null;

  return (
    <div className='w-full'>
      <Script
        src={`${GSI_SRC}?hl=${locale}`}
        strategy='afterInteractive'
        // onReady runs after the first load and again on every remount.
        onReady={() => void setUp()}
        onError={() => setState('failed')}
      />
      <div
        ref={slotRef}
        className={`${BUTTON_SLOT_CLASS} flex justify-center ${state === 'loading' ? 'opacity-0' : ''}`}
        aria-busy={state === 'loading'}
      />
      {state === 'failed' && (
        <p role='alert' className='mt-xs text-center text-sm text-destructive'>
          {t('unavailable')}
        </p>
      )}
    </div>
  );
}
