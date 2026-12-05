'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CircleAlert, Globe, Info, Laptop, LogOut, Monitor, Smartphone } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProfile, useSessions, useSignOutPending } from '@/hooks/use-settings';
import { accountPasswordOf } from '@/lib/sign-in-provider';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import type { ActiveSession, SessionDeviceInfo } from '@/types/settings';

import {
  ReauthSignOutForm,
  sameSignOutTarget,
  type SignOutOutcome,
  type SignOutTarget,
} from './reauth-sign-out-form';
import { describeDevice, formatSessionDate } from './session-display';

/**
 * The account's signed-in devices: each with its name and last activity, this
 * device marked, "Terminate" on every other one, and "Sign out all other
 * devices" while there is one. Both ask who it is first, inline
 * (`ReauthSignOutForm`), one form at a time; while a sign-out is on its way
 * every other sign-out button waits for it.
 *
 * One component for every dashboard account that manages its own security: the
 * merchant settings' Sessions tab and the admin security page (admins and
 * moderators). `GET /auth/sessions` serves any signed-in role.
 */

/**
 * Icon for the device a session came from.
 *
 * Literal JSX tags rather than returning a component and rendering the result
 * through a capitalised local. A dynamic tag is not statically determinable, so
 * the React Compiler could not tell a stable imported icon from a component
 * defined during render.
 */
function DeviceIcon({
  device,
  className,
}: {
  device: SessionDeviceInfo | undefined;
  className?: string;
}) {
  const haystack = describeDevice(device)?.toLowerCase();
  if (!haystack) return <Monitor className={className} />;
  if (
    haystack.includes('mobile') ||
    haystack.includes('android') ||
    haystack.includes('iphone') ||
    haystack.includes('ios')
  )
    return <Smartphone className={className} />;
  if (
    haystack.includes('chrome') ||
    haystack.includes('firefox') ||
    haystack.includes('safari') ||
    haystack.includes('edge')
  )
    return <Globe className={className} />;
  return <Laptop className={className} />;
}

function SessionCard({
  session,
  onSignOut,
  confirmForm,
  signOutPending,
}: {
  session: ActiveSession;
  /** Opens the form that signs this device out, named as the card names it. */
  onSignOut: (device: string) => void;
  /** That form, while it is open for this device. */
  confirmForm: ReactNode;
  /** A sign-out is on its way: no other one starts meanwhile. */
  signOutPending: boolean;
}) {
  const t = useTranslations('dashboard.settings.sessions');
  const locale = useLocale();
  const deviceLabel = describeDevice(session.deviceInfo);
  const ipAddress = session.deviceInfo?.ipAddress;
  // Falls back to when the session started: a session with no recorded activity
  // is still worth dating, and showing nothing looks like a rendering fault.
  const lastActiveDate =
    formatSessionDate(locale, session.lastActivityAt) ??
    formatSessionDate(locale, session.createdAt);

  return (
    <li className='space-y-md rounded-xl border border-border p-lg'>
      <div className='flex items-center justify-between'>
        <div className='flex items-center gap-md'>
          <div className='size-10 rounded-lg bg-primary-500/[0.08] flex items-center justify-center'>
            <DeviceIcon device={session.deviceInfo} className='size-5 text-primary-500' />
          </div>
          <div>
            <div className='flex items-center gap-sm'>
              <p className='text-sm font-medium'>{deviceLabel ?? t('unknownDevice')}</p>
              {session.isCurrentSession && (
                <Badge
                  variant='default'
                  className='text-xs bg-emerald-500/10 text-emerald-600 border-emerald-200'
                >
                  {t('currentSession')}
                </Badge>
              )}
            </div>
            <p className='text-xs text-muted-foreground'>
              {ipAddress && <span>{ipAddress} · </span>}
              {lastActiveDate ? t('lastActive', { date: lastActiveDate }) : t('lastActiveUnknown')}
            </p>
          </div>
        </div>
        {!session.isCurrentSession && (
          <Button
            variant='outline'
            size='sm'
            onClick={() => onSignOut(deviceLabel ?? t('unknownDevice'))}
            disabled={confirmForm !== null || signOutPending}
            className='text-destructive border-destructive/30 hover:bg-destructive/10'
          >
            {t('terminate')}
          </Button>
        )}
      </div>
      {confirmForm}
    </li>
  );
}

export interface SessionsListProps {
  /** The title's level in the page it sits in: `h2` as a tab of its own, `h3` under a section heading. */
  titleAs?: 'h2' | 'h3';
}

export function SessionsList({ titleAs: Title = 'h2' }: SessionsListProps) {
  const t = useTranslations('dashboard.settings.sessions');
  const tCommon = useTranslations('common');
  const { data: sessions, isLoading, isError, error, refetch } = useSessions();
  const failureCopy = useFailureCopy();
  const profile = useProfile();
  const account = accountPasswordOf(profile.data);
  const signOutPending = useSignOutPending();

  /** The one sign-out being confirmed; one form at a time. */
  const [confirming, setConfirming] = useState<SignOutTarget | null>(null);
  /** The same, read when an answer arrives (its handler may be from an earlier render). */
  const confirmingNow = useRef<SignOutTarget | null>(null);
  /** Said once a device turned out to be gone already. */
  const [goneNotice, setGoneNotice] = useState(false);

  function ask(target: SignOutTarget) {
    setGoneNotice(false);
    confirmingNow.current = target;
    setConfirming(target);
  }

  /**
   * Closes the form a request was for, and only that one: an answer that
   * comes back after its form is gone never closes another.
   */
  function closeForm(target: SignOutTarget, outcome: SignOutOutcome | null) {
    if (!sameSignOutTarget(confirmingNow.current, target)) return;
    confirmingNow.current = null;
    setConfirming(null);
    setGoneNotice(outcome === 'gone');
  }

  const formFor = (target: SignOutTarget) => (
    <ReauthSignOutForm target={target} account={account} onClose={closeForm} />
  );

  if (isLoading) {
    return (
      <div
        data-testid='sessions-loading'
        className='glass rounded-2xl p-[24px] shadow-soft space-y-md'
      >
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className='h-16 w-full rounded-xl' />
        ))}
      </div>
    );
  }

  if (isError) {
    const { message, reference } = failureCopy(error, t('error'));
    return (
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <div className='flex flex-col items-center justify-center py-6xl gap-md text-center'>
          <CircleAlert className='size-12 text-muted-foreground' />
          <div className='space-y-xxs'>
            <p className='text-sm text-muted-foreground'>{message}</p>
            <FailureReference reference={reference} />
          </div>
          <Button variant='outline' size='sm' onClick={() => void refetch()}>
            {tCommon('retry')}
          </Button>
        </div>
      </div>
    );
  }

  const hasOtherDevices = sessions?.some(session => !session.isCurrentSession) === true;
  // The device being confirmed left the list (another tab or the phone signed
  // it out, and the list was read again): its form is gone, and it says why.
  const confirmedDeviceGone =
    confirming?.kind === 'one' &&
    sessions !== undefined &&
    !sessions.some(session => session.sessionId === confirming.sessionId);

  return (
    // CSS, not framer-motion: the same 300 ms rise, without 120 KB of animation
    // library on admin security (check:bundle), and still for reduced motion.
    <div className='motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 motion-safe:duration-300'>
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <Title className='font-display text-xl text-primary-500 font-semibold'>{t('title')}</Title>
        <p className='text-sm text-muted-foreground mt-xs mb-2xl'>{t('subtitle')}</p>

        {(goneNotice || confirmedDeviceGone) && (
          <p role='status' className='mb-lg flex items-start gap-xs text-sm text-muted-foreground'>
            <Info className='mt-xxs size-4 shrink-0' aria-hidden='true' />
            <span>{t('errors.sessionGone')}</span>
          </p>
        )}

        {hasOtherDevices && (
          <div className='mb-lg space-y-md'>
            <Button
              variant='outline'
              size='sm'
              onClick={() => ask({ kind: 'others' })}
              disabled={confirming?.kind === 'others' || signOutPending}
              className='text-destructive border-destructive/30 hover:bg-destructive/10'
            >
              <LogOut className='size-4 me-sm' aria-hidden='true' />
              {t('endOthers')}
            </Button>
            {confirming?.kind === 'others' && formFor(confirming)}
          </div>
        )}

        {!sessions || sessions.length === 0 ? (
          <div className='flex flex-col items-center justify-center py-6xl gap-md text-center'>
            <Monitor className='size-12 text-muted-foreground' />
            <p className='text-sm text-muted-foreground'>{t('noSessions')}</p>
          </div>
        ) : (
          <ul className='space-y-md'>
            {sessions.map(session => (
              <SessionCard
                key={session.sessionId}
                session={session}
                onSignOut={device => ask({ kind: 'one', sessionId: session.sessionId, device })}
                confirmForm={
                  confirming?.kind === 'one' && confirming.sessionId === session.sessionId
                    ? formFor(confirming)
                    : null
                }
                signOutPending={signOutPending}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
