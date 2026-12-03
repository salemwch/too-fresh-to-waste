'use client';

import { useState, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  ScrollText,
  Shield,
  TriangleAlert,
  Users,
  Eye,
  User,
  Activity,
  ShieldAlert,
  Settings,
} from 'lucide-react';
import { Card, CardContent, Button, Separator } from '@foodwaste/ui';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { AdminModuleHeader } from '@/components/dashboard/admin/admin-module-header';
import { AdminTabNav, type AdminTab } from '@/components/dashboard/admin/admin-tab-nav';
import { AdminKpiRow, type KpiItem } from '@/components/dashboard/admin/admin-kpi-row';
import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { AdminPageFallback } from '@/components/dashboard/admin/admin-page-fallback';
import { cn } from '@/lib/utils';
import { useAuditLogs, useAuditStats } from '@/hooks/use-admin';
import { adminService } from '@/services/admin.service';
import { AUDIT_EXPORT_MAX_DAYS, type AuditLogItem, type AuditLogSearchParams } from '@/types/admin';
import { saveFile } from '@/lib/save-file';
import { MS_PER_DAY } from '@/hooks/useClock';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import {
  useAdminActionLabel,
  useAuditTargetTypeLabel,
} from '@/components/dashboard/admin/admin-action-label';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const exportError = actionErrorToast('admin-audit-export-error');

/** The export range: `AUDIT_EXPORT_MAX_DAYS` back from `end`, as the route takes it (ISO 8601). */
function exportRangeEndingAt(end: Date): { startDate: string; endDate: string } {
  const start = new Date(end.getTime() - AUDIT_EXPORT_MAX_DAYS * MS_PER_DAY);
  return { startDate: start.toISOString(), endDate: end.toISOString() };
}

/**
 * Renders the icon for an action category.
 *
 * Replaces a `getActionCategoryIcon()` helper whose result was assigned to a
 * capitalised local and rendered as `<Icon />`. Nothing was really constructed -
 * it returned one of a fixed set of imported lucide icons - but a dynamic JSX
 * tag is not statically determinable, so the React Compiler could not tell that
 * from a component defined during render, and reported it at both call sites.
 */
function ActionCategoryIcon({ action, className }: { action: string; className?: string }) {
  // Literal tags, not `<Icon />` from a variable. A dynamic tag is not
  // statically determinable, so the compiler cannot tell a stable imported icon
  // from a component defined per render - which is what it was reporting.
  if (action.startsWith('user_')) return <ShieldAlert className={className} />;
  if (action.startsWith('establishment_')) return <Shield className={className} />;
  if (action.startsWith('order_')) return <Activity className={className} />;
  if (action.startsWith('review_')) return <Eye className={className} />;
  if (action.startsWith('system_') || action.startsWith('bulk_'))
    return <Settings className={className} />;
  return <Activity className={className} />;
}

type ActionCategory = 'admin' | 'security' | 'system';

function getActionCategory(action: string): ActionCategory {
  if (action.startsWith('user_suspended') || action.startsWith('user_blocked')) return 'security';
  if (action.startsWith('system_')) return 'system';
  return 'admin';
}

// ─── Detail Drawer ───────────────────────────────────────────────────────────

function AuditDetailDrawer({
  entry,
  open,
  onClose,
}: {
  entry: AuditLogItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const fmt = useFormat();
  const t = useTranslations('adminAuditLog.drawer');
  const actionLabel = useAdminActionLabel();
  const targetTypeLabel = useAuditTargetTypeLabel();
  if (!entry) return null;

  return (
    <Sheet open={open} onOpenChange={v => !v && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-lg'>
        <SheetTitle className='sr-only'>{t('title')}</SheetTitle>
        <div className='space-y-0'>
          <div className='-mx-2xl -mt-2xl mb-0 border-b border-border/60 bg-muted/20 px-2xl pb-xl pt-xl pe-14'>
            <div className='flex items-start gap-md'>
              <div className='rounded-lg p-sm bg-muted'>
                <ActionCategoryIcon action={entry.action} className='size-5 text-foreground' />
              </div>
              <div>
                <p className='text-base font-semibold'>{actionLabel(entry.action)}</p>
                <p className='mt-xxs text-xs text-muted-foreground'>
                  {fmt.dateTime(entry.timestamp) ?? MISSING_COUNT}
                </p>
              </div>
            </div>
          </div>

          <div className='space-y-xl py-xl'>
            <section className='space-y-2.5'>
              <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                {t('eventInfo')}
              </h3>
              {[
                { label: t('admin'), value: entry.adminEmail, icon: User },
                {
                  label: t('action'),
                  value: actionLabel(entry.action),
                  icon: Activity,
                },
                ...(entry.targetId
                  ? [{ label: t('targetId'), value: entry.targetId, icon: Eye }]
                  : []),
                {
                  label: t('targetType'),
                  value: targetTypeLabel(entry.targetType),
                  icon: ScrollText,
                },
              ].map(row => (
                <div key={row.label} className='flex items-center justify-between'>
                  <div className='flex items-center gap-1.5 text-muted-foreground'>
                    <row.icon className='size-3' />
                    <span className='text-xs'>{row.label}</span>
                  </div>
                  <span className='text-xs font-medium'>{row.value}</span>
                </div>
              ))}
              {entry.ipAddress && (
                <div className='flex items-center justify-between'>
                  <span className='text-xs text-muted-foreground'>{t('ipAddress')}</span>
                  <span className='font-mono text-[11px]'>{entry.ipAddress}</span>
                </div>
              )}
            </section>

            {entry.reason && (
              <>
                <Separator />
                <section className='space-y-sm'>
                  <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                    {t('reason')}
                  </h3>
                  <p className='text-xs text-foreground rounded-lg border border-border/60 bg-muted/20 p-md'>
                    {entry.reason}
                  </p>
                </section>
              </>
            )}

            {(entry.previousValue || entry.newValue) && (
              <>
                <Separator />
                <section className='space-y-sm'>
                  <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                    {t('changes')}
                  </h3>
                  {entry.previousValue && (
                    <div className='space-y-xs'>
                      <p className='text-[10px] font-medium text-muted-foreground'>{t('before')}</p>
                      <pre className='text-[11px] rounded-lg border border-border/60 bg-muted/20 p-sm overflow-x-auto'>
                        {JSON.stringify(entry.previousValue, null, 2)}
                      </pre>
                    </div>
                  )}
                  {entry.newValue && (
                    <div className='space-y-xs'>
                      <p className='text-[10px] font-medium text-muted-foreground'>{t('after')}</p>
                      <pre className='text-[11px] rounded-lg border border-border/60 bg-muted/20 p-sm overflow-x-auto'>
                        {JSON.stringify(entry.newValue, null, 2)}
                      </pre>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ─── Content ─────────────────────────────────────────────────────────────────

function AuditLogContent() {
  const fmt = useFormat();
  const t = useTranslations('adminAuditLog');
  const tCategory = useTranslations('dashboard.adminShared.auditCategories');
  const actionLabel = useAdminActionLabel();
  const targetTypeLabel = useAuditTargetTypeLabel();
  const failureCopy = useFailureCopy();
  const searchParams = useSearchParams();
  const currentTab = searchParams.get('tab') ?? 'all';

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<AuditLogItem | null>(null);

  const queryParams: AuditLogSearchParams = {
    page,
    limit: 20,
    ...(currentTab === 'admin'
      ? { targetType: 'user' as const }
      : currentTab === 'security'
        ? { targetType: 'system' as const }
        : {}),
    ...(search ? { adminId: search } : {}),
  };

  const { data: auditResponse, isLoading } = useAuditLogs(queryParams);
  const { data: stats, isRefetchError: statsStale } = useAuditStats(30);

  const logs = auditResponse?.logs ?? [];
  const total = auditResponse?.total ?? 0;
  const totalPages = auditResponse?.totalPages ?? 1;

  const tabs: AdminTab[] = [
    { key: 'all', label: t('tabs.all') },
    { key: 'admin', label: t('tabs.adminActions') },
    { key: 'security', label: t('tabs.security') },
  ];

  const topActionKey = stats?.actionsByType
    ? Object.entries(stats.actionsByType).sort(([, a], [, b]) => b - a)[0]?.[0]
    : undefined;
  const topAction = topActionKey !== undefined ? actionLabel(topActionKey) : MISSING_COUNT;

  const activeAdmins = stats?.actionsByAdmin?.length ?? 0;

  const kpis: KpiItem[] = [
    {
      label: t('kpi.totalEvents'),
      value: fmt.count(stats?.totalActions),
      icon: ScrollText,
      iconBg: 'bg-indigo-50',
      iconColor: 'text-indigo-600',
    },
    {
      label: t('kpi.activeAdmins'),
      value: activeAdmins.toString(),
      icon: Users,
      iconBg: 'bg-violet-50',
      iconColor: 'text-violet-600',
    },
    {
      label: t('kpi.topAction'),
      value: topAction.length > 14 ? topAction.slice(0, 14) + '…' : topAction,
      icon: Activity,
      iconBg: 'bg-sky-50',
      iconColor: 'text-sky-600',
    },
    {
      label: t('kpi.securityAlerts'),
      value: (stats?.targetsByType?.['system'] ?? 0).toString(),
      icon: TriangleAlert,
      iconBg: 'bg-rose-50',
      iconColor: 'text-rose-600',
      highlight: (stats?.targetsByType?.['system'] ?? 0) > 0,
    },
  ];

  const handleSearch = useCallback((value: string) => {
    setSearch(value);
    setPage(1);
  }, []);

  const handleExport = useCallback(async () => {
    // The page has no date filter, so the export is the longest range the
    // route accepts, ending now.
    const { startDate, endDate } = exportRangeEndingAt(new Date());
    try {
      const response = await adminService.exportAuditLogs({ startDate, endDate, format: 'csv' });
      const csv = response.data.data.data;
      // A CSV export answers with the text; anything else is not a file to save.
      if (typeof csv !== 'string') throw new Error('Audit log export answered without CSV text');
      saveFile(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
        `audit-logs-${startDate.slice(0, 10)}-to-${endDate.slice(0, 10)}.csv`,
      );
      exportError.clear();
    } catch (error) {
      const { message, reference } = failureCopy(error, t('exportFailed'));
      exportError.show(message, reference);
    }
  }, [failureCopy, t]);

  const columns: ColumnDef<AuditLogItem>[] = [
    {
      key: 'timestamp',
      header: t('columns.time'),
      render: e => (
        <div>
          <p className='text-xs tabular-nums'>{fmt.relative(e.timestamp) ?? MISSING_COUNT}</p>
          <p className='text-[10px] text-muted-foreground'>
            {fmt.time(e.timestamp) ?? MISSING_COUNT}
          </p>
        </div>
      ),
    },
    {
      key: 'admin',
      header: t('columns.admin'),
      render: e => <span className='text-xs truncate max-w-[140px] block'>{e.adminEmail}</span>,
    },
    {
      key: 'action',
      header: t('columns.action'),
      render: e => {
        return (
          <div className='flex items-center gap-sm'>
            <ActionCategoryIcon
              action={e.action}
              className='size-3.5 text-muted-foreground shrink-0'
            />
            <span className='text-xs'>{actionLabel(e.action)}</span>
          </div>
        );
      },
    },
    {
      key: 'target',
      header: t('columns.target'),
      render: e => (
        <div>
          <p className='text-xs font-medium'>{e.targetId ?? MISSING_COUNT}</p>
          <p className='text-[10px] text-muted-foreground'>{targetTypeLabel(e.targetType)}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: t('columns.severity'),
      render: e => {
        const cat = getActionCategory(e.action);
        const styles = {
          admin: 'bg-muted text-muted-foreground',
          security: 'bg-rose-50 text-rose-700 border-rose-200',
          system: 'bg-amber-50 text-amber-700 border-amber-200',
        };
        return (
          <span
            className={cn(
              'inline-flex rounded-full border px-sm py-xxs text-[10px] font-semibold',
              styles[cat],
            )}
          >
            {tCategory(cat)}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: '',
      render: e => (
        <Button
          variant='ghost'
          size='sm'
          className='h-9 w-9 p-0'
          onClick={() => setSelectedEntry(e)}
        >
          <Eye className='size-3.5' />
          <span className='sr-only'>{t('viewEntry')}</span>
        </Button>
      ),
    },
  ];

  return (
    <div className='space-y-xl'>
      <AdminModuleHeader
        title={t('title')}
        subtitle={t('subtitle')}
        onExport={handleExport}
        exportLabel={t('exportCSV')}
      />

      <AdminKpiRow items={kpis} loading={!stats} stale={statsStale} />

      <Card className='border-border/60'>
        <CardContent className='p-0'>
          <AdminTabNav tabs={tabs} />
          <div className='p-lg'>
            <AdminDataTable
              columns={columns}
              data={logs}
              isLoading={isLoading}
              page={page}
              totalPages={totalPages}
              total={total}
              onPageChange={setPage}
              searchPlaceholder={t('searchPlaceholder')}
              onSearchChange={handleSearch}
              onRowClick={row => setSelectedEntry(row)}
              emptyIcon={ScrollText}
              emptyTitle={t('empty.title')}
              emptyDescription={t('empty.description')}
            />
          </div>
        </CardContent>
      </Card>

      <AuditDetailDrawer
        entry={selectedEntry}
        open={!!selectedEntry}
        onClose={() => setSelectedEntry(null)}
      />
    </div>
  );
}

export default function AdminAuditLogPage() {
  return (
    <Suspense fallback={<AdminPageFallback />}>
      <AuditLogContent />
    </Suspense>
  );
}
