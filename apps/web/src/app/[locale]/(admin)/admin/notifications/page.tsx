'use client';

import { useState, Suspense, type SyntheticEvent } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import type { ApiSchemas } from '@foodwaste/shared';
import {
  Bell,
  Send,
  Clock,
  CircleCheck,
  Users,
  Store,
  Plus,
  Target,
  Megaphone,
  CircleAlert,
  Truck,
} from 'lucide-react';
import { Card, CardContent, Button, Input, Label, Separator } from '@foodwaste/ui';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AdminModuleHeader } from '@/components/dashboard/admin/admin-module-header';
import { AdminTabNav, type AdminTab } from '@/components/dashboard/admin/admin-tab-nav';
import { AdminKpiRow, type KpiItem } from '@/components/dashboard/admin/admin-kpi-row';
import { AdminPageFallback } from '@/components/dashboard/admin/admin-page-fallback';
import { FailureReference } from '@/components/failure-reference';
import {
  EnginePerformanceSkeleton,
  EngineRulesSkeleton,
} from '@/components/dashboard/admin/notification-engine/engine-tab-skeletons';
import { useAdminNotificationStats, useAdminBroadcast } from '@/hooks/use-admin';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';

// ─── Engine tabs: their own chunks ──────────────────────────────────────────

/*
 * Rules and Performance carry the engine admin (forms, wording editor, history,
 * stats table), which most visits to this page never open, so each is a chunk
 * of its own. Calling a loader again returns the same download, so reaching a
 * tab link with the pointer or focus starts it and the click finds it there.
 * `ssr: false`: both read admin-only queries behind the auth guard.
 */
const loadRulesTab = () =>
  import('@/components/dashboard/admin/notification-engine/engine-rules-tab').then(
    m => m.EngineRulesTab,
  );
const loadPerformanceTab = () =>
  import('@/components/dashboard/admin/notification-engine/engine-performance-tab').then(
    m => m.EnginePerformanceTab,
  );
const EngineRulesTab = dynamic(loadRulesTab, {
  ssr: false,
  loading: () => <EngineRulesSkeleton />,
});
const EnginePerformanceTab = dynamic(loadPerformanceTab, {
  ssr: false,
  loading: () => <EnginePerformanceSkeleton />,
});
const TAB_LOADERS: Readonly<Record<string, () => Promise<unknown>>> = Object.freeze({
  rules: loadRulesTab,
  performance: loadPerformanceTab,
});

/** Starts the chunk of the tab whose link the pointer or focus just reached. */
function preloadTabOf(event: SyntheticEvent) {
  const href = (event.target as Element).closest('a')?.getAttribute('href');
  const key = href ? new URLSearchParams(href.split('?')[1] ?? '').get('tab') : null;
  if (key) void TAB_LOADERS[key]?.();
}

// ─── Broadcast Builder Drawer ───────────────────────────────────────────────

function BroadcastBuilderDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('adminNotifications');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [segment, setSegment] = useState<'all' | 'consumers' | 'merchants'>('all');
  const [channel, setChannel] = useState<'push' | 'in_app' | 'both'>('both');

  const broadcast = useAdminBroadcast();
  const failureCopy = useFailureCopy();
  const sendFailure = broadcast.isError ? failureCopy(broadcast.error, t('builder.error')) : null;

  const handleSend = () => {
    if (!title.trim() || !message.trim()) return;
    broadcast.mutate(
      { title: title.trim(), body: message.trim(), targetSegment: segment, channel },
      {
        onSuccess: () => {
          setTitle('');
          setMessage('');
          onClose();
        },
      },
    );
  };

  return (
    <Sheet open={open} onOpenChange={v => !v && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-xl'>
        <SheetTitle className='sr-only'>Send Broadcast</SheetTitle>
        <div className='space-y-0'>
          <div className='-mx-2xl -mt-2xl mb-0 border-b border-border/60 bg-muted/20 px-2xl pb-xl pt-xl pe-14'>
            <h2 className='text-base font-semibold'>{t('builder.title')}</h2>
            <p className='mt-xxs text-xs text-muted-foreground'>{t('builder.subtitle')}</p>
          </div>

          <div className='space-y-xl py-xl'>
            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('builder.campaignTitle')}</Label>
              <Input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t('builder.titlePlaceholder')}
                className='h-8 text-xs'
              />
            </div>

            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('builder.message')}</Label>
              <Textarea
                value={message}
                onChange={e => setMessage(e.target.value)}
                placeholder={t('builder.messagePlaceholder')}
                rows={3}
                className='text-xs resize-none'
              />
              <p className='text-[10px] text-muted-foreground'>{message.length}/200</p>
            </div>

            <Separator />

            <div className='grid grid-cols-2 gap-md'>
              <div className='space-y-1.5'>
                <Label className='text-xs font-medium'>{t('builder.targetSegment')}</Label>
                <Select value={segment} onValueChange={v => setSegment(v as typeof segment)}>
                  <SelectTrigger className='h-8 text-xs'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='all'>{t('segments.all')}</SelectItem>
                    <SelectItem value='consumers'>{t('segments.consumers')}</SelectItem>
                    <SelectItem value='merchants'>{t('segments.merchants')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className='space-y-1.5'>
                <Label className='text-xs font-medium'>{t('builder.channel')}</Label>
                <Select value={channel} onValueChange={v => setChannel(v as typeof channel)}>
                  <SelectTrigger className='h-8 text-xs'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='push'>Push</SelectItem>
                    <SelectItem value='in_app'>In-App</SelectItem>
                    <SelectItem value='both'>Push + In-App</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Separator />

            <div className='space-y-sm'>
              <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                {t('builder.preview')}
              </h3>
              <div className='rounded-lg border border-border/60 bg-muted/20 p-lg'>
                <div className='flex items-start gap-md'>
                  <div className='rounded-lg bg-primary/10 p-sm shrink-0'>
                    <Bell className='size-4 text-primary' />
                  </div>
                  <div className='min-w-0'>
                    <p className='text-sm font-semibold'>{title || t('builder.previewTitle')}</p>
                    <p className='text-xs text-muted-foreground mt-xxs'>
                      {message || t('builder.previewMessage')}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className='flex gap-sm pt-sm'>
              <Button
                size='sm'
                className='flex-1 text-xs'
                onClick={handleSend}
                disabled={broadcast.isPending || !title.trim() || !message.trim()}
              >
                <Send className='me-1.5 size-3.5' />
                {broadcast.isPending ? t('builder.sending') : t('builder.sendNow')}
              </Button>
              <Button size='sm' variant='ghost' className='text-xs' onClick={onClose}>
                {t('builder.cancel')}
              </Button>
            </div>

            {sendFailure && (
              <div role='alert' className='space-y-xxs'>
                <p className='text-xs text-destructive'>{sendFailure.message}</p>
                <FailureReference reference={sendFailure.reference} />
              </div>
            )}
            {broadcast.isSuccess && (
              <p className='text-xs text-emerald-600'>{t('builder.success')}</p>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ─── Channel Breakdown Card ─────────────────────────────────────────────────

function ChannelBreakdownCard({
  channels,
}: {
  channels: Array<{ channel: string; count: number }>;
}) {
  const fmt = useFormat();
  const t = useTranslations('adminNotifications');
  const totalCount = channels.reduce((s, c) => s + c.count, 0);

  // Keyed by every backend channel: a channel added there fails type-check until it has a label.
  const channelLabels: Record<
    ApiSchemas['NotificationResponseDto']['channel'],
    { label: string; icon: typeof Bell }
  > = {
    order_updates: { label: t('channels.orderUpdates'), icon: CircleCheck },
    marketing: { label: t('channels.marketing'), icon: Megaphone },
    pickup_reminders: { label: t('channels.pickupReminders'), icon: Clock },
    security: { label: t('channels.security'), icon: CircleAlert },
    offers: { label: t('channels.offers'), icon: Target },
    admin: { label: t('channels.admin'), icon: Users },
    leaderboard: { label: t('channels.leaderboard'), icon: Store },
    driver_jobs: { label: t('channels.driverJobs'), icon: Truck },
  };

  return (
    <Card className='border-border/60'>
      <CardContent className='p-xl'>
        <h3 className='text-sm font-semibold mb-lg'>{t('channelBreakdown')}</h3>
        <div className='space-y-md'>
          {channels.map(ch => {
            const pct = totalCount > 0 ? (ch.count / totalCount) * 100 : 0;
            const info = channelLabels[
              ch.channel as ApiSchemas['NotificationResponseDto']['channel']
            ] ?? { label: ch.channel, icon: Bell };
            const Icon = info.icon;
            return (
              <div key={ch.channel} className='space-y-1.5'>
                <div className='flex items-center justify-between'>
                  <div className='flex items-center gap-1.5'>
                    <Icon className='size-3 text-muted-foreground' />
                    <span className='text-xs font-medium'>{info.label}</span>
                  </div>
                  <span className='text-xs text-muted-foreground tabular-nums'>
                    {fmt.count(ch.count)} ({pct.toFixed(0)}%)
                  </span>
                </div>
                <div className='h-1.5 w-full rounded-full bg-muted'>
                  <div
                    className='h-1.5 rounded-full bg-primary transition-all'
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
          {channels.length === 0 && (
            <p className='text-xs text-muted-foreground text-center py-lg'>{t('noChannelData')}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Content ─────────────────────────────────────────────────────────────────

function NotificationsContent() {
  const fmt = useFormat();
  const t = useTranslations('adminNotifications');
  const searchParams = useSearchParams();
  const currentTab = searchParams.get('tab') ?? 'overview';
  const [builderOpen, setBuilderOpen] = useState(false);
  // Rules stays mounted once opened, so a draft survives a visit to another tab (DESIGN.md §13.8).
  const [rulesVisited, setRulesVisited] = useState(currentTab === 'rules');
  if (currentTab === 'rules' && !rulesVisited) setRulesVisited(true);

  const { data: stats, isLoading, isRefetchError: statsStale } = useAdminNotificationStats();

  const tabs: AdminTab[] = [
    { key: 'overview', label: t('tabs.overview') },
    { key: 'channels', label: t('tabs.channels') },
    { key: 'rules', label: t('tabs.rules') },
    { key: 'performance', label: t('tabs.performance') },
  ];

  const kpis: KpiItem[] = [
    {
      label: t('kpi.totalSent'),
      value: fmt.count(stats?.totalSent),
      icon: Send,
      iconBg: 'bg-indigo-50',
      iconColor: 'text-indigo-600',
    },
    {
      label: t('kpi.deliveryRate'),
      value: stats ? `${stats.deliveryRate}%` : MISSING_VALUE,
      icon: CircleCheck,
      iconBg: 'bg-emerald-50',
      iconColor: 'text-emerald-600',
    },
    {
      label: t('kpi.pending'),
      value: fmt.count(stats?.pendingCount),
      icon: Clock,
      iconBg: 'bg-amber-50',
      iconColor: 'text-amber-600',
      highlight: (stats?.pendingCount ?? 0) > 0,
    },
    {
      label: t('kpi.failed'),
      value: fmt.count(stats?.failedCount),
      icon: CircleAlert,
      iconBg: 'bg-rose-50',
      iconColor: 'text-rose-600',
      highlight: (stats?.failedCount ?? 0) > 0,
    },
  ];

  return (
    <div className='space-y-xl'>
      <AdminModuleHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button size='sm' className='text-xs' onClick={() => setBuilderOpen(true)}>
            <Plus className='me-1.5 size-3.5' />
            {t('sendBroadcast')}
          </Button>
        }
      />

      <AdminKpiRow items={kpis} loading={isLoading} stale={statsStale} />

      <Card className='border-border/60'>
        <CardContent className='p-0'>
          <div onPointerOver={preloadTabOf} onFocus={preloadTabOf}>
            <AdminTabNav tabs={tabs} />
          </div>
          <div className='p-lg'>
            {currentTab === 'overview' && (
              <div className='grid grid-cols-1 lg:grid-cols-2 gap-xl'>
                <Card className='border-border/60'>
                  <CardContent className='p-xl'>
                    <h3 className='text-sm font-semibold mb-lg'>{t('overview.summary')}</h3>
                    <div className='space-y-md'>
                      {[
                        {
                          label: t('overview.totalSent'),
                          value: fmt.count(stats?.totalSent),
                        },
                        {
                          label: t('overview.delivered'),
                          value: fmt.count(stats?.deliveredCount),
                        },
                        {
                          label: t('overview.failed'),
                          value: fmt.count(stats?.failedCount),
                        },
                        {
                          label: t('overview.pending'),
                          value: fmt.count(stats?.pendingCount),
                        },
                        {
                          label: t('overview.deliveryRate'),
                          value: stats ? `${stats.deliveryRate}%` : MISSING_VALUE,
                        },
                      ].map(row => (
                        <div key={row.label} className='flex items-center justify-between'>
                          <span className='text-xs text-muted-foreground'>{row.label}</span>
                          <span className='text-xs font-semibold tabular-nums'>{row.value}</span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <ChannelBreakdownCard channels={stats?.channelBreakdown ?? []} />
              </div>
            )}

            {currentTab === 'channels' && (
              <ChannelBreakdownCard channels={stats?.channelBreakdown ?? []} />
            )}

            {rulesVisited && (
              <div hidden={currentTab !== 'rules'}>
                <EngineRulesTab active={currentTab === 'rules'} />
              </div>
            )}

            {currentTab === 'performance' && <EnginePerformanceTab />}
          </div>
        </CardContent>
      </Card>

      <BroadcastBuilderDrawer open={builderOpen} onClose={() => setBuilderOpen(false)} />
    </div>
  );
}

export default function AdminNotificationsPage() {
  return (
    <Suspense fallback={<AdminPageFallback />}>
      <NotificationsContent />
    </Suspense>
  );
}
