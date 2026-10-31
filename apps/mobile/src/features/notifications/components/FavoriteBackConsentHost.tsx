/**
 * Decides when the first-save consent sheet opens and what each answer does.
 * Mounted once in the signed-in consumer tree (MainStack).
 *
 * Opens: an offer was saved online (`favoriteBackPrompt`), the server says
 * `promptEligible`, and the sheet has not been shown since sign-in. A failed
 * consent read shows nothing: no prompt rather than a wrong one.
 *
 * "Yes, tell me": PUT `granted` (source `first_save_sheet`), then the phone:
 * allowed -> close; Android can still ask -> its dialog, then close whatever
 * the answer (no settings screen after a fresh "Don't allow"); already blocked
 * -> the blocked face with "Open settings". Then the permission is reported.
 * A failed PUT keeps the sheet open with a toast and the buttons usable.
 *
 * "Not now", the scrim, Android Back and a swipe down: PUT `not_now` once and
 * close; a failure there is only logged (the server asks again in 30 days, or
 * at the next save after a restart).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';

import { Logger } from '@/utils/logger';
import { showErrorToast } from '@/utils/toast';

import { useDecideFavoriteBack, useFavoriteBackConsent } from '../hooks/useFavoriteBackConsent';
import { favoriteBackPrompt } from '../services/favoriteBackPrompt';
import {
  askNotificationPermission,
  readNotificationPermission,
} from '../services/notificationPermission';
import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

import { FavoriteBackSheet } from './FavoriteBackSheet';

/** idle: closed; checking: reading the consent after a save; ask / blocked: the sheet's faces. */
type Phase = 'idle' | 'checking' | 'ask' | 'blocked';

export function FavoriteBackConsentHost(): React.JSX.Element {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>('idle');
  const [canAsk, setCanAsk] = useState(false);
  const [pending, setPending] = useState(false);

  /** Shown once per sign-in: a "Not now" that failed to save is not asked again at the next save. */
  const shownRef = useRef(false);
  /** One answer at a time: no double submit, and one `not_now` per dismissal. */
  const answeringRef = useRef(false);

  const consent = useFavoriteBackConsent(phase === 'checking');
  const { mutateAsync: decide } = useDecideFavoriteBack();

  useEffect(
    () =>
      favoriteBackPrompt.subscribe(() => {
        if (shownRef.current) return;
        setPhase(current => (current === 'idle' ? 'checking' : current));
      }),
    [],
  );

  // After a save: wait for a settled read (a stale cache is refetched first).
  const { isFetching, isError, data } = consent;
  useEffect(() => {
    if (phase !== 'checking' || isFetching) return undefined;
    if (isError || data?.promptEligible !== true) {
      setPhase('idle');
      return undefined;
    }

    let live = true;
    void readNotificationPermission().then(permission => {
      if (!live) return;
      shownRef.current = true;
      setCanAsk(permission?.access === 'askable');
      setPhase('ask');
    });
    return () => {
      live = false;
    };
  }, [phase, isFetching, isError, data]);

  const close = useCallback(() => setPhase('idle'), []);

  const handleYes = useCallback(async () => {
    if (answeringRef.current) return;
    answeringRef.current = true;
    setPending(true);

    try {
      await decide({ decision: 'granted', source: 'first_save_sheet' });
    } catch (error) {
      Logger.warn('[FavoriteBackConsent] Saving "yes" failed', {}, error as Error);
      showErrorToast(t('favoriteBack.answerFailed'));
      answeringRef.current = false;
      setPending(false);
      return;
    }

    const permission = await readNotificationPermission();
    if (permission?.access === 'askable') {
      await askNotificationPermission();
      close();
    } else if (permission?.access === 'blocked') {
      setPhase('blocked');
    } else {
      // Allowed already, or unreadable: nothing more to ask for.
      close();
    }

    answeringRef.current = false;
    setPending(false);
    void reportOsPermissionIfChanged();
  }, [decide, close, t]);

  const handleNotNow = useCallback(() => {
    if (answeringRef.current) return;
    answeringRef.current = true;
    close();
    decide({ decision: 'not_now', source: 'first_save_sheet' })
      .catch((error: unknown) => {
        Logger.warn('[FavoriteBackConsent] Saving "not now" failed', {}, error as Error);
      })
      .finally(() => {
        answeringRef.current = false;
      });
  }, [decide, close]);

  const handleDismiss = useCallback(() => {
    // Closing the question is "Not now"; closing the blocked face is "Done".
    if (phase === 'ask') handleNotNow();
    else close();
  }, [phase, handleNotNow, close]);

  const handleOpenSettings = useCallback(() => {
    close();
    Linking.openSettings().catch((error: unknown) => {
      Logger.warn('[FavoriteBackConsent] Could not open the phone settings', {}, error as Error);
    });
  }, [close]);

  const handleYesPress = useCallback(() => {
    void handleYes();
  }, [handleYes]);

  return (
    <FavoriteBackSheet
      visible={phase === 'ask' || phase === 'blocked'}
      face={phase === 'blocked' ? 'blocked' : 'ask'}
      canAsk={canAsk}
      pending={pending}
      onYes={handleYesPress}
      onNotNow={handleNotNow}
      onDismiss={handleDismiss}
      onOpenSettings={handleOpenSettings}
      onDone={close}
    />
  );
}
