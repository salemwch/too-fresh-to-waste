'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, CheckCheck, RefreshCw } from 'lucide-react';
import { cn } from '@foodwaste/ui';

import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useLatestNotifications,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useUnreadNotificationCount,
} from '@/hooks/use-notifications';
import { useShowAfterDelay } from '@/hooks/use-show-after-delay';
import { useRouter } from '@/i18n/routing';
import { useAuthStore } from '@/lib/auth';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';
import type { InboxNotification } from '@/services/notifications.service';

import { hasNotificationInbox, notificationHref } from './notification-target';

/** Skeleton rows while the list loads: the height of three notifications. */
const SKELETON_ROWS = [0, 1, 2] as const;
/** Past this the badge reads "99+". */
const BADGE_MAX = 99;

/**
 * The one bell of every dashboard header (merchant welcome header, merchant and
 * admin shells): the unread count on it, and under it, in
 * place (owner: no new page), the newest notifications in the reader's own
 * language as the server wrote them. Tapping one marks it read and goes where
 * it points (`notificationHref`); "Mark all as read" clears the count.
 * Shown only to the roles something is sent to (`hasNotificationInbox`): in
 * the admin shell, nobody yet.
 */
export function NotificationsBell() {
  const role = useAuthStore(s => s.user?.role);
  // Nothing is sent to the other roles' inboxes yet: no bell, nothing read.
  return hasNotificationInbox(role) ? <InboxBell role={role} /> : null;
}

function InboxBell({ role }: { role: string | undefined }) {
  const t = useTranslations('dashboard.notificationsBell');
  const tCommon = useTranslations('common');
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const titleId = useId();

  // The shop's shell refreshes it on its socket's events.
  const unread = useUnreadNotificationCount().data ?? 0;
  const latest = useLatestNotifications(open);
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const showSkeleton = useShowAfterDelay(latest.isLoading);

  const close = useCallback((giveFocusBack: boolean) => {
    setOpen(false);
    if (giveFocusBack) bellRef.current?.focus();
  }, []);

  // A tap anywhere else closes the list; Escape closes it and gives the focus
  // back to the bell.
  useEffect(() => {
    if (!open) return undefined;
    function onMouseDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) close(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') close(true);
    }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  const { mutate: markOneRead } = markRead;
  const choose = useCallback(
    (notification: InboxNotification) => {
      if (!notification.isRead) markOneRead(notification.id);
      const href = notificationHref(notification, role);
      if (href === null) return;
      close(false);
      router.push(href);
    },
    [markOneRead, close, router, role],
  );

  const notifications = latest.data?.notifications ?? [];
  const anyUnread = unread > 0 || notifications.some(n => !n.isRead);

  let body: React.ReactNode;
  if (latest.isLoading) {
    body = (
      <div
        className={cn('space-y-sm px-md py-sm', !showSkeleton && 'opacity-0')}
        aria-hidden={!showSkeleton}
        data-testid='notifications-skeleton'
      >
        {SKELETON_ROWS.map(row => (
          <Skeleton key={row} className='h-11 rounded-lg' />
        ))}
      </div>
    );
  } else if (latest.isError) {
    // The heading says the list did not load; under it only the server's own
    // words ('' when none came) and its reference.
    const { message, reference } = failureCopy(latest.error, '');
    body = (
      <div role='alert' className='px-md py-md'>
        <p className='text-sm font-medium text-red-700'>{t('loadFailed')}</p>
        {message !== '' && <p className='text-xs text-red-500 mt-xs'>{message}</p>}
        <FailureReference reference={reference} className='mt-xs' />
        <Button
          variant='outline'
          size='sm'
          className='mt-sm'
          onClick={() => void latest.refetch()}
          disabled={latest.isFetching}
        >
          <RefreshCw aria-hidden='true' />
          {tCommon('retry')}
        </Button>
      </div>
    );
  } else if (notifications.length === 0) {
    body = (
      <div className='flex flex-col items-center gap-sm px-lg py-xl text-center'>
        <Bell size={24} className='text-muted-foreground' aria-hidden='true' />
        <p className='text-sm font-semibold text-primary-500'>{t('emptyTitle')}</p>
        <p className='text-xs text-muted-foreground'>{t('emptyHint')}</p>
      </div>
    );
  } else {
    body = (
      <ul className='max-h-96 overflow-y-auto divide-y divide-border'>
        {notifications.map(notification => (
          <li key={notification.id}>
            <button
              type='button'
              onClick={() => choose(notification)}
              className='w-full min-h-11 flex items-start gap-sm px-md py-sm text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            >
              <span
                aria-hidden='true'
                className={cn(
                  'mt-1.5 size-2 shrink-0 rounded-full',
                  notification.isRead ? 'bg-transparent' : 'bg-accent',
                )}
              />
              <span className='min-w-0 flex-1'>
                <span
                  className={cn(
                    'block text-sm text-primary-500',
                    notification.isRead ? 'font-medium' : 'font-semibold',
                  )}
                >
                  {notification.title}
                </span>
                {!notification.isRead && <span className='sr-only'>{t('unread')}</span>}
                <span className='block text-xs text-muted-foreground line-clamp-2'>
                  {notification.body}
                </span>
                <span className='block text-xs text-muted-foreground mt-xxs'>
                  {fmt.relative(notification.createdAt)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div ref={rootRef} className='relative'>
      <button
        ref={bellRef}
        type='button'
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread > 0 ? t('buttonLabelUnread', { count: unread }) : t('title')}
        className='relative size-11 grid place-items-center rounded-full glass shadow-soft'
      >
        <Bell size={17} className='text-primary-500' aria-hidden='true' />
        {unread > 0 && (
          <span
            aria-hidden='true'
            className='absolute -top-xxs -end-xxs min-w-5 h-5 px-xs grid place-items-center rounded-full bg-accent text-xs font-semibold text-accent-foreground'
          >
            {unread > BADGE_MAX ? `${BADGE_MAX}+` : fmt.count(unread)}
          </span>
        )}
      </button>

      {open && (
        <section
          id={panelId}
          aria-labelledby={titleId}
          aria-busy={latest.isLoading}
          className='absolute end-0 top-full mt-sm z-20 w-80 overflow-hidden rounded-lg border border-border bg-card shadow-md'
        >
          <div className='flex items-center justify-between gap-sm ps-md pe-xs border-b border-border'>
            <h2 id={titleId} className='py-sm text-sm font-semibold text-primary-500'>
              {t('title')}
            </h2>
            {anyUnread && !latest.isLoading && !latest.isError && notifications.length > 0 && (
              <button
                type='button'
                onClick={() => markAllRead.mutate()}
                className='min-h-11 flex items-center gap-xs px-sm text-xs font-medium text-primary-500 hover:underline'
              >
                <CheckCheck size={14} aria-hidden='true' />
                {t('markAllRead')}
              </button>
            )}
          </div>
          {body}
        </section>
      )}
    </div>
  );
}
