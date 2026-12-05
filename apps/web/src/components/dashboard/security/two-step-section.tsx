'use client';

import { useState, type ComponentType, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { CircleAlert, RotateCw, ShieldCheck, ShieldOff } from 'lucide-react';
import { Button } from '@foodwaste/ui';

import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/use-auth';
import { useMfaStatus, useProfile } from '@/hooks/use-settings';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy } from '@/lib/use-failure-copy';

import { OtherDevicesSignedOut, SignedOutEverywhere } from './other-devices-signed-out';
import { MFA_ERROR_COPY } from './two-step-errors';
import type { TwoStepNotice, TwoStepPanelProps, TwoStepPanelStart } from './two-step-panel';

type PanelComponent = ComponentType<TwoStepPanelProps>;

/** The forms once their chunk has loaded, kept for every later open. */
let loadedPanel: PanelComponent | null = null;

const loadPanel = () =>
  import('./two-step-panel').then(module => {
    loadedPanel = module.TwoStepPanel;
    return module.TwoStepPanel;
  });

const PANEL_SKELETON = <Skeleton className='h-[88px] w-full rounded-lg' />;

/** A part of the section that could not load: why, Retry, and what the caller adds. */
function LoadFailed({
  message,
  reference = null,
  onRetry,
  children,
}: {
  message: string;
  /** The failed request's reference (`useFailureCopy`); none for a chunk that did not load. */
  reference?: string | null;
  onRetry: () => void;
  children?: ReactNode;
}) {
  const t = useTranslations('dashboard.twoStep');
  return (
    <div role='alert' className='space-y-sm'>
      <p className='flex items-start gap-xs text-sm text-error'>
        <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
        <span>{message}</span>
      </p>
      <FailureReference reference={reference} />
      <div className='flex flex-wrap gap-sm'>
        <Button type='button' variant='outline' className='h-11 text-sm' onClick={onRetry}>
          <RotateCw className='me-sm size-4' aria-hidden='true' />
          {t('retry')}
        </Button>
        {children}
      </div>
    </div>
  );
}

/**
 * Where the forms would be when their chunk could not be fetched (offline, or
 * a deploy replaced it): the reason, Retry, and Cancel back to the status. A
 * failed chunk is not thrown to the route's error page, which would drop the
 * whole security page.
 */
function PanelUnavailable(props: TwoStepPanelProps) {
  const t = useTranslations('dashboard.twoStep');
  const [Panel, setPanel] = useState<PanelComponent | null>(() => loadedPanel);
  const [retrying, setRetrying] = useState(false);

  if (Panel) return <Panel {...props} />;
  if (retrying) return PANEL_SKELETON;

  const retry = () => {
    setRetrying(true);
    loadPanel().then(
      loaded => setPanel(() => loaded),
      () => setRetrying(false),
    );
  };

  return (
    <LoadFailed message={t('panelError')} onRetry={retry}>
      <Button
        type='button'
        variant='ghost'
        className='h-11 text-sm'
        onClick={() => props.onClose(null)}
      >
        {t('cancel')}
      </Button>
    </LoadFailed>
  );
}

/**
 * The forms are their own chunk: every security page shows the status, few
 * open a form. Pointing at or focusing a button that opens one fetches it
 * ahead, so the skeleton is rarely seen. A chunk that fails resolves to
 * `PanelUnavailable`, which can fetch it again.
 */
const TwoStepPanel = dynamic(() => loadPanel().catch((): PanelComponent => PanelUnavailable), {
  ssr: false,
  loading: () => PANEL_SKELETON,
});

/** A failed read-ahead is answered when the form opens, not left unhandled. */
const preloadPanel = () => {
  loadPanel().catch(() => undefined);
};

/**
 * Two-step verification in the account's security settings: whether it is on,
 * how many backup codes are left, and the buttons that open its forms (turn
 * on, new codes, turn off). The forms, and the secrets they hold, live in
 * `TwoStepPanel`.
 */
export function TwoStepSection() {
  const t = useTranslations('dashboard.twoStep');
  const status = useMfaStatus();
  const failureCopy = useFailureCopy();
  const { logout } = useAuth();
  // Read ahead for the form: whether the password is required is known before it opens.
  useProfile();

  const [panel, setPanel] = useState<TwoStepPanelStart | null>(null);
  /** What a closed form left to say: a refusal, or what happened to the sessions. */
  const [notice, setNotice] = useState<TwoStepNotice | null>(null);

  // "Your other devices were signed out" belongs to turning it off here. When
  // the status turns on underneath (another tab, the phone), it goes, and it
  // does not come back if the status turns off again elsewhere. Adjusted
  // while rendering, as React advises for state derived from a change.
  const isEnabled = status.data?.isEnabled;
  const [seenEnabled, setSeenEnabled] = useState(isEnabled);
  if (isEnabled !== seenEnabled) {
    setSeenEnabled(isEnabled);
    if (isEnabled === true && notice?.kind === 'signed-out-others') setNotice(null);
  }

  function open(next: TwoStepPanelStart) {
    setNotice(null);
    setPanel(next);
  }

  function closePanel(next: TwoStepNotice | null) {
    setPanel(null);
    setNotice(next);
  }

  const panelButton = { onPointerEnter: preloadPanel, onFocus: preloadPanel } as const;

  const noticeBox =
    notice?.kind === 'signed-out-others' ? (
      <OtherDevicesSignedOut />
    ) : notice?.kind === 'signed-out-everywhere' ? (
      <SignedOutEverywhere onSignInAgain={logout} />
    ) : notice?.kind === 'refused' ? (
      <div
        role='alert'
        className='flex items-start gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-sm text-sm text-destructive'
      >
        <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
        <p>{t(MFA_ERROR_COPY[notice.code])}</p>
      </div>
    ) : null;

  const renderStatus = () => {
    // Offline with nothing cached the query is paused, not failed: it would
    // hold the skeleton for ever, so it gets the failure's answer and Retry.
    if (status.isPending && status.fetchStatus !== 'paused') {
      return PANEL_SKELETON;
    }
    if (status.isError || status.isPending) {
      // A paused query (offline) has no error: the section's own words, no reference.
      const { message, reference } = failureCopy(status.error, t('statusError'));
      return (
        <LoadFailed message={message} reference={reference} onRetry={() => void status.refetch()} />
      );
    }
    const { isEnabled, backupCodesRemaining } = status.data;
    if (!isEnabled) {
      return (
        <div className='space-y-md'>
          <p className='text-sm text-muted-foreground'>{t('offDescription')}</p>
          {noticeBox}
          <Button
            type='button'
            className='h-11 text-sm'
            onClick={() => open('start')}
            {...panelButton}
          >
            {t('turnOn')}
          </Button>
        </div>
      );
    }
    return (
      <div className='space-y-md'>
        <p className='text-sm text-muted-foreground'>{t('onDescription')}</p>
        <p
          className={`text-sm font-medium ${backupCodesRemaining === 0 ? 'text-error' : 'text-foreground'}`}
        >
          {t('codesRemaining', { count: backupCodesRemaining })}
        </p>
        {noticeBox}
        <div className='flex flex-wrap gap-sm'>
          <Button
            type='button'
            variant='outline'
            className='h-11 text-sm'
            onClick={() => open('regenerate')}
            {...panelButton}
          >
            {t('newCodes')}
          </Button>
          <Button
            type='button'
            variant='outline'
            className='h-11 border-destructive/30 text-sm text-destructive hover:bg-destructive/5'
            onClick={() => open('disable')}
            {...panelButton}
          >
            {t('turnOff')}
          </Button>
        </div>
      </div>
    );
  };

  const enabled = status.data?.isEnabled === true;

  return (
    <section
      aria-labelledby='two-step-title'
      className='space-y-md rounded-xl border border-border bg-card p-lg'
    >
      <div className='flex items-center justify-between gap-sm'>
        <div className='flex items-center gap-sm'>
          {enabled ? (
            <ShieldCheck className='size-5 text-success' aria-hidden='true' />
          ) : (
            <ShieldOff className='size-5 text-muted-foreground' aria-hidden='true' />
          )}
          <h2 id='two-step-title' className='text-md font-semibold text-foreground'>
            {t('title')}
          </h2>
        </div>
        {status.data && (
          <Badge variant={enabled ? 'default' : 'outline'}>{enabled ? t('on') : t('off')}</Badge>
        )}
      </div>
      {/* A form wins over the status: the codes stay while the status reloads. */}
      {panel === null ? renderStatus() : <TwoStepPanel initial={panel} onClose={closePanel} />}
    </section>
  );
}
