'use client';

import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Flag, LifeBuoy, MessageSquareWarning, Share2, Star } from 'lucide-react';

import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import {
  AdminWorkQueue,
  queueCount,
  queueHint,
  type WorkQueueItem,
} from '@/components/dashboard/admin/admin-work-queue';
import {
  useModerationStats,
  useReviewQueueTotal,
  useSocialPostsWaitingTotal,
  useTicketStats,
} from '@/hooks/use-admin';
import { useFailureCopy } from '@/lib/use-failure-copy';

/**
 * A moderator's dashboard: the five queues their role works, nothing else.
 *
 * Each source is one the API opens to a moderator (report stats,
 * `ModerationAccessGuard`; the review queues, `REVIEW_MODERATION_ROLES`; the
 * social post queue and support tickets, `@Roles(ADMIN, MODERATOR)`), so no
 * tile shows a refusal. Money, health, analytics and the admin audit feed are
 * admin-only and are never requested here.
 *
 * Each tile opens its own queue (`?tab=flagged`, `?view=socialPosts`), so the
 * work is one tap away. Report counts are the moderator's own: the API scopes
 * them to reports assigned to them or to nobody.
 */
export function ModeratorDashboard() {
  const t = useTranslations('adminDashboard');
  const failureCopy = useFailureCopy();

  const reports = useModerationStats();
  const reviews = useReviewQueueTotal('pending');
  const flagged = useReviewQueueTotal('flagged');
  const posts = useSocialPostsWaitingTotal();
  const tickets = useTicketStats();

  const retry = useCallback(() => {
    void reports.refetch();
    void reviews.refetch();
    void flagged.refetch();
    void posts.refetch();
    void tickets.refetch();
  }, [reports, reviews, flagged, posts, tickets]);

  const items = useMemo<WorkQueueItem[]>(() => {
    const words = { nothing: t('queue.nothing'), unavailable: t('queue.unavailable') };

    const reportCount = queueCount(reports.data, reports.isError, stats => stats.pending);
    const assigned = reports.data?.assignedToMe ?? 0;
    const reviewCount = queueCount(reviews.data, reviews.isError, total => total);
    const flaggedCount = queueCount(flagged.data, flagged.isError, total => total);
    const postCount = queueCount(posts.data, posts.isError, total => total);
    const ticketCount = queueCount(tickets.data, tickets.isError, stats => stats.open);

    return [
      {
        id: 'reports',
        label: t('queue.reports'),
        count: reportCount,
        icon: Flag,
        href: '/admin/moderation',
        hint: queueHint(
          reportCount,
          assigned > 0 ? t('queue.reportsAssigned', { count: assigned }) : t('queue.reportsHint'),
          words,
        ),
        stale: reports.isRefetchError,
      },
      {
        id: 'reviews',
        label: t('queue.reviews'),
        count: reviewCount,
        icon: Star,
        href: '/admin/reviews',
        hint: queueHint(reviewCount, t('queue.reviewsHint'), words),
        stale: reviews.isRefetchError,
      },
      {
        id: 'flagged',
        label: t('queue.flaggedReviews'),
        count: flaggedCount,
        icon: MessageSquareWarning,
        href: '/admin/reviews?tab=flagged',
        hint: queueHint(flaggedCount, t('queue.flaggedReviewsHint'), words),
        stale: flagged.isRefetchError,
      },
      {
        id: 'socialPosts',
        label: t('queue.socialPosts'),
        count: postCount,
        icon: Share2,
        href: '/admin/moderation?view=socialPosts',
        hint: queueHint(postCount, t('queue.socialPostsHint'), words),
        stale: posts.isRefetchError,
      },
      {
        id: 'tickets',
        label: t('queue.tickets'),
        count: ticketCount,
        icon: LifeBuoy,
        href: '/admin/support-tickets',
        hint: queueHint(ticketCount, t('queue.ticketsHint'), words),
        stale: tickets.isRefetchError,
      },
    ];
  }, [
    reports.data,
    reports.isError,
    reports.isRefetchError,
    reviews.data,
    reviews.isError,
    reviews.isRefetchError,
    flagged.data,
    flagged.isError,
    flagged.isRefetchError,
    posts.data,
    posts.isError,
    posts.isRefetchError,
    tickets.data,
    tickets.isError,
    tickets.isRefetchError,
    t,
  ]);

  // Only when none ever loaded: a failed refresh keeps the counts, marked stale.
  const failed =
    reports.isLoadingError &&
    reviews.isLoadingError &&
    flagged.isLoadingError &&
    posts.isLoadingError &&
    tickets.isLoadingError;
  // Every queue failed: the first one's reason and reference stand for all.
  const failure = failed ? failureCopy(reports.error, t('errors.queueBody')) : null;

  return (
    <div className='flex flex-col gap-2xl'>
      <header className='min-w-0'>
        <h1 className='font-heading text-2xl leading-tight'>{t('title')}</h1>
        <p className='text-muted-foreground mt-xxs text-sm'>{t('moderatorSubtitle')}</p>
      </header>

      <section className='flex flex-col gap-md'>
        <h2 className='text-sm font-semibold uppercase tracking-wide text-muted-foreground'>
          {t('queue.title')}
        </h2>
        {failure ? (
          <AdminErrorState
            title={t('errors.queueTitle')}
            description={failure.message}
            reference={failure.reference}
            retryLabel={t('errors.retry')}
            onRetry={retry}
          />
        ) : (
          <AdminWorkQueue items={items} />
        )}
      </section>
    </div>
  );
}
