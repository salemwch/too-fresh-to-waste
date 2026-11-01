/**
 * Decides when the first-save consent sheet opens and what each answer does.
 * Mounted once in MainStack, the signed-in tree of every role but driver; it
 * reads the consent only for a consumer.
 *
 * Opens: a consumer saved an offer online (`favoriteBackPrompt`), the server
 * says `promptEligible`, the sheet has not been shown since sign-in, and the
 * save was at most 5 s ago when the reads land (a slow network does not open
 * it later, over whatever screen the user reached). A failed consent read
 * shows nothing: no prompt rather than a wrong one.
 *
 * "Yes, tell me": PUT `granted` (source `first_save_sheet`) in the background,
 * and at once the phone:
 * allowed or unsupported -> close; Android can still ask -> its dialog, then
 * close whatever the user answered there (no settings screen after a
 * "Don't allow"); already blocking -> the blocked face with "Open settings".
 * "Already blocking" is known before asking (a refusal recorded earlier,
 * Android below 13), or from a request that answered without showing a
 * dialog. Allowed, but the Offers channel off on the phone (Android): the
 * channel face with "Open phone settings" (the channel's page), so the sheet
 * never promises alerts the phone hides. Then the permission is reported. A
 * `pending` covers only those phone steps, so the scrim cannot turn a "yes"
 * into "not now" mid-way. A failed PUT (offline too: it fails at once) puts
 * the cached consent back and says so with a toast pointing at Settings.
 *
 * "Not now", the scrim, Android Back and a swipe down: PUT `not_now` once and
 * close; a failure there is only logged (the server asks again in 30 days, or
 * at the next save after a restart).
 *
 * On close, a screen reader's focus goes back to the heart that was tapped.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Linking } from 'react-native';

import { UserRole } from '@foodwaste/shared';

import { useAppSelector } from '@/hooks/redux';
import { Logger } from '@/utils/logger';
import { showErrorToast } from '@/utils/toast';

import { useDecideFavoriteBack, useFavoriteBackConsent } from '../hooks/useFavoriteBackConsent';
import { favoriteBackPrompt, type FocusReturn } from '../services/favoriteBackPrompt';
import {
  askNotificationPermission,
  readNotificationPermission,
} from '../services/notificationPermission';
import {
  isOffersChannelOff,
  openOffersChannelSettings,
  readOffersChannel,
} from '../services/offersChannel';
import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

import { FavoriteBackSheet } from './FavoriteBackSheet';

/** A save older than this when the reads land does not open the sheet. */
const PROMPT_MAX_DELAY_MS = 5000;

/** idle: closed; checking: reading the consent after a save; ask / blocked / channelOff: the sheet's faces. */
type Phase = 'idle' | 'checking' | 'ask' | 'blocked' | 'channelOff';

const isVisible = (phase: Phase): phase is 'ask' | 'blocked' | 'channelOff' =>
  phase === 'ask' || phase === 'blocked' || phase === 'channelOff';

export function FavoriteBackConsentHost(): React.JSX.Element {
  const { t } = useTranslation();
  const isConsumer = useAppSelector(s => s.auth.user?.role) === UserRole.CONSUMER;
  const [phase, setPhase] = useState<Phase>('idle');
  const [canAsk, setCanAsk] = useState(false);
  const [pending, setPending] = useState(false);

  /** Shown once per sign-in: a "Not now" that failed to save is not asked again at the next save. */
  const shownRef = useRef(false);
  /** One answer at a time: no double submit, and one `not_now` per dismissal. */
  const answeringRef = useRef(false);
  /** When the save that started this check happened, and the heart that was tapped. */
  const requestedAtRef = useRef(0);
  const returnFocusRef = useRef<FocusReturn | undefined>(undefined);
  /** Read in the subscription, which is made once. */
  const isConsumerRef = useRef(isConsumer);
  isConsumerRef.current = isConsumer;
  /** Signed out meanwhile (the tree unmounts): no toast on the sign-in screen. */
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  const consent = useFavoriteBackConsent(phase === 'checking');
  const { mutateAsync: decide } = useDecideFavoriteBack();

  useEffect(
    () =>
      favoriteBackPrompt.subscribe(returnFocus => {
        if (shownRef.current || !isConsumerRef.current) return;
        setPhase(current => {
          if (current !== 'idle') return current;
          requestedAtRef.current = Date.now();
          returnFocusRef.current = returnFocus;
          return 'checking';
        });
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
      if (Date.now() - requestedAtRef.current > PROMPT_MAX_DELAY_MS) {
        setPhase('idle');
        return;
      }
      shownRef.current = true;
      setCanAsk(permission?.access === 'askable');
      setPhase('ask');
    });
    return () => {
      live = false;
    };
  }, [phase, isFetching, isError, data]);

  // Closed after being shown: focus back to the heart.
  const wasShownRef = useRef(false);
  useEffect(() => {
    const visible = isVisible(phase);
    if (wasShownRef.current && !visible) {
      const target = returnFocusRef.current?.current;
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      returnFocusRef.current = undefined;
    }
    wasShownRef.current = visible;
  }, [phase]);

  const close = useCallback(() => setPhase('idle'), []);

  const handleYes = useCallback(async () => {
    if (answeringRef.current) return;
    answeringRef.current = true;
    setPending(true);

    // Saved in the background: the sheet moves on with the phone's own steps
    // and never waits on the network. A failure is put back in the cache by
    // the mutation and said here, pointing at Settings (the sheet is gone).
    decide({ decision: 'granted', source: 'first_save_sheet' }).catch((error: unknown) => {
      Logger.warn('[FavoriteBackConsent] Saving "yes" failed', {}, error as Error);
      if (mountedRef.current) showErrorToast(t('favoriteBack.answerFailedLater'));
    });

    const permission = await readNotificationPermission();
    let blocked = permission?.access === 'blocked';
    if (permission?.access === 'askable') {
      // A refusal in Android's dialog just closes; only a phone that answered
      // without a dialog was already blocking.
      blocked = (await askNotificationPermission()) === 'blocked';
    }
    // Allowed, unsupported or unreadable: nothing more to ask for. Allowed
    // with the Offers channel off: say so (the reading's own appEnabled, so a
    // "Don't allow" in the dialog, iOS or an unreadable channel show nothing).
    const channelOff = !blocked && isOffersChannelOff(await readOffersChannel());

    answeringRef.current = false;
    void reportOsPermissionIfChanged();
    if (!mountedRef.current) return;
    setPending(false);
    if (blocked) setPhase('blocked');
    else if (channelOff) setPhase('channelOff');
    else close();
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
    // Closing the question is "Not now"; closing a signed-up face is "Done".
    if (phase === 'ask') handleNotNow();
    else close();
  }, [phase, handleNotNow, close]);

  const handleOpenSettings = useCallback(() => {
    close();
    if (phase === 'channelOff') {
      void openOffersChannelSettings();
      return;
    }
    Linking.openSettings().catch((error: unknown) => {
      Logger.warn('[FavoriteBackConsent] Could not open the phone settings', {}, error as Error);
    });
  }, [phase, close]);

  const handleYesPress = useCallback(() => {
    void handleYes();
  }, [handleYes]);

  return (
    <FavoriteBackSheet
      visible={isVisible(phase)}
      face={isVisible(phase) ? phase : 'ask'}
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
