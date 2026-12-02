'use client';

import { useState, useCallback, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import type { LucideIcon } from 'lucide-react';
import {
  Users,
  UserCheck,
  UserX,
  Clock,
  Ellipsis,
  Eye,
  Trash2,
  Activity,
  ShieldAlert,
  LogIn,
  CircleAlert,
  Copy,
  TrendingUp,
  TrendingDown,
  Minus,
  Mail,
  Phone,
  Calendar,
  Hash,
  Shield,
  CircleCheck,
  CircleX,
  ChevronRight,
} from 'lucide-react';
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Sheet,
  SheetContent,
  SheetTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Separator,
} from '@foodwaste/ui';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { UserRole, UserStatus } from '@foodwaste/shared';
import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { StatusBadge } from '@/components/dashboard/admin/status-badge';
import { AdminDetailSheetSkeleton } from '@/components/dashboard/admin/admin-skeletons';
import { ConfirmActionDialog } from '@/components/dashboard/admin/confirm-action-dialog';
import { FailureReference } from '@/components/failure-reference';
import {
  useUserSearch,
  useUserDetail,
  useUpdateUserStatus,
  useUserOverview,
  useUserActivity,
  useDeleteUser,
} from '@/hooks/use-admin';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { resolveProfileImage } from '@/lib/media';
import type { AdminUser, UserSearchParams } from '@/types/admin';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getInitials(first: string, last: string) {
  return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
}

/** One toast for a refused status change or deletion, replaced by the next one. */
const userActionError = actionErrorToast('admin-user-action-error');

const ENGLISH_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * The API names the most active day in English, as Tunis days are labelled on
 * the server (`Mon Mar 02 2026`, Luxon `ccc LLL dd yyyy`). The page shows it
 * as a date in its own language instead. Noon UTC keeps the same calendar day
 * in every time zone a browser can be in. Anything else is `null`: the row is
 * left out rather than shown in English.
 */
function activityDay(label: string | undefined): Date | null {
  const match = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{2}) (\d{4})$/u.exec(label ?? '');
  if (!match) return null;
  const month = ENGLISH_MONTHS.indexOf(match[1] ?? '');
  const day = Number(match[2]);
  const date = new Date(Date.UTC(Number(match[3]), month, day, 12));
  return month >= 0 && date.getUTCMonth() === month && date.getUTCDate() === day ? date : null;
}

// The semantic colour of the last-activity column; its label is `fmt.relative`.
function lastActivityTone(iso: string | undefined): { dot: string; text: string } {
  if (!iso) return { dot: 'bg-muted-foreground/30', text: 'text-muted-foreground/60' };

  const diff = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diff / 3_600_000);
  const days = Math.floor(diff / 86_400_000);

  if (hours < 24) return { dot: 'bg-success', text: 'text-success' };
  if (days < 7) return { dot: 'bg-emerald-400', text: 'text-foreground' };
  if (days < 30) return { dot: 'bg-amber-400', text: 'text-muted-foreground' };
  if (days < 90) return { dot: 'bg-warning', text: 'text-warning' };
  return { dot: 'bg-destructive/70', text: 'text-destructive/70' };
}

type ActionType = 'suspend' | 'activate' | 'block' | 'delete';

// ─── Sub-components ───────────────────────────────────────────────────────────

function InfoRow({
  icon: Icon,
  label,
  value,
  badge,
}: {
  icon: LucideIcon;
  label: string;
  value: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <div className='flex items-center justify-between gap-lg'>
      <div className='flex items-center gap-1.5 text-muted-foreground'>
        <Icon className='size-3 shrink-0' />
        <span className='text-xs'>{label}</span>
      </div>
      <div className='flex items-center gap-1.5'>
        <span className='text-xs font-medium'>{value}</span>
        {badge}
      </div>
    </div>
  );
}

function VerifiedBadge({ ok }: { ok: boolean }) {
  return ok ? (
    <CircleCheck className='size-3.5 shrink-0 text-success' />
  ) : (
    <CircleX className='size-3.5 shrink-0 text-muted-foreground/50' />
  );
}

function VerificationCard({
  label,
  ok,
  icon: Icon,
}: {
  label: string;
  ok: boolean;
  icon: LucideIcon;
}) {
  const t = useTranslations('dashboard.admin.users.detail');
  return (
    <div
      className={`flex items-center gap-2.5 rounded-lg border p-md ${
        ok ? 'border-success/20 bg-success/5' : 'border-border/60 bg-muted/20'
      }`}
    >
      <Icon className={`size-4 shrink-0 ${ok ? 'text-success' : 'text-muted-foreground'}`} />
      <div>
        <p className='text-xs font-medium'>{label}</p>
        <p className={`text-[10px] ${ok ? 'text-success' : 'text-muted-foreground'}`}>
          {ok ? t('verified') : t('notVerified')}
        </p>
      </div>
    </div>
  );
}

function AdminActionRow({
  label,
  description,
  colorClass,
  borderClass,
  onClick,
}: {
  label: string;
  description: string;
  colorClass: string;
  borderClass: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-lg border px-lg py-md text-start transition-colors ${borderClass}`}
    >
      <div>
        <p className={`text-sm font-medium ${colorClass}`}>{label}</p>
        <p className='mt-xxs text-xs text-muted-foreground'>{description}</p>
      </div>
      <ChevronRight className={`size-4 shrink-0 opacity-60 ${colorClass}`} />
    </button>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function AdminUsersPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.admin.users');
  const tCommon = useTranslations('common');

  const [params, setParams] = useState<UserSearchParams>({ page: 1, limit: 20 });
  const [searchInput, setSearchInput] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    open: boolean;
    type: ActionType;
    userId: string;
    userName: string;
  } | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const { data: userList, isLoading } = useUserSearch(params);
  const {
    data: selectedUser,
    isLoading: loadingDetail,
    isError: isUserDetailError,
    error: userDetailError,
    refetch: refetchUser,
  } = useUserDetail(selectedUserId);
  const failureCopy = useFailureCopy();
  const userDetailFailure = isUserDetailError
    ? failureCopy(userDetailError, t('detail.loadFailedBody'))
    : null;
  const { data: overview } = useUserOverview();
  const { data: userActivity, isLoading: loadingActivity } = useUserActivity(selectedUserId);
  const mostActiveDay = useMemo(
    () => activityDay(userActivity?.metrics.mostActiveDay),
    [userActivity?.metrics.mostActiveDay],
  );
  const updateStatus = useUpdateUserStatus();
  const deleteUser = useDeleteUser();

  const handleSearchChange = useCallback((value: string) => {
    setSearchInput(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setParams(p => {
        const { search: _s, ...rest } = p;
        return { ...rest, page: 1, ...(value ? { search: value } : {}) };
      });
    }, 300);
  }, []);

  function handleRoleFilter(value: string) {
    setParams(p => {
      const { role: _r, ...rest } = p;
      return value !== 'all' ? { ...rest, page: 1, role: value as UserRole } : { ...rest, page: 1 };
    });
  }

  function handleStatusFilter(value: string) {
    setParams(p => {
      const { status: _s, ...rest } = p;
      return value !== 'all'
        ? { ...rest, page: 1, status: value as UserStatus }
        : { ...rest, page: 1 };
    });
  }

  function openAction(user: AdminUser, type: ActionType) {
    setActionDialog({
      open: true,
      type,
      userId: user.id,
      userName: `${user.firstName} ${user.lastName}`,
    });
  }

  function handleConfirmAction(reason?: string) {
    if (!actionDialog) return;

    if (actionDialog.type === 'delete') {
      deleteUser.mutate(
        { userId: actionDialog.userId, reason: reason ?? '' },
        {
          onSuccess: () => {
            userActionError.clear();
            setActionDialog(null);
            setSelectedUserId(null);
          },
          onError: error => {
            const { message, reference } = failureCopy(error, t('deleteFailed'));
            userActionError.show(message, reference);
          },
        },
      );
      return;
    }

    const statusMap: Record<Exclude<ActionType, 'delete'>, UserStatus> = {
      suspend: UserStatus.SUSPENDED,
      activate: UserStatus.ACTIVE,
      block: UserStatus.BLOCKED,
    };
    updateStatus.mutate(
      {
        userId: actionDialog.userId,
        payload: { status: statusMap[actionDialog.type], reason: reason ?? '' },
      },
      {
        onSuccess: () => {
          userActionError.clear();
          setActionDialog(null);
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('actionFailed'));
          userActionError.show(message, reference);
        },
      },
    );
  }

  const users = userList?.users ?? [];
  const total = userList?.total ?? 0;
  const totalPages = userList?.totalPages ?? 1;

  const columns: ColumnDef<AdminUser>[] = [
    {
      key: 'user',
      header: t('columns.user'),
      render: user => (
        <div className='flex items-center gap-2.5'>
          <Avatar className='size-7 shrink-0'>
            <AvatarImage src={resolveProfileImage(user.profileImage, user.avatar) ?? undefined} />
            <AvatarFallback className='text-[10px]'>
              {getInitials(user.firstName, user.lastName)}
            </AvatarFallback>
          </Avatar>
          <span className='text-xs font-medium'>
            {user.firstName} {user.lastName}
          </span>
        </div>
      ),
    },
    {
      key: 'email',
      header: t('columns.email'),
      render: user => <span className='text-xs text-muted-foreground'>{user.email}</span>,
    },
    {
      key: 'role',
      header: t('columns.role'),
      render: user => <StatusBadge status={user.role} variant='role' />,
    },
    {
      key: 'status',
      header: t('columns.status'),
      render: user => <StatusBadge status={user.status} variant='user' />,
    },
    {
      key: 'lastActivity',
      header: t('columns.lastActivity'),
      render: user => {
        const { dot, text } = lastActivityTone(user.lastLoginAt);
        const label = (user.lastLoginAt && fmt.relative(user.lastLoginAt)) || t('never');
        return (
          <div className='flex items-center gap-1.5'>
            <span className={`size-1.5 shrink-0 rounded-full ${dot}`} />
            <span className={`text-xs tabular-nums ${text}`}>{label}</span>
          </div>
        );
      },
    },
    {
      key: 'noShows',
      header: t('columns.noShows'),
      render: user => {
        const count = user.noShowCount ?? 0;
        if (count === 0) return <span className='text-xs text-muted-foreground/50'>—</span>;
        return (
          <span
            className={`text-xs font-medium tabular-nums ${count >= 3 ? 'text-rose-600' : 'text-orange-500'}`}
          >
            {count}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: t('columns.actions'),
      render: user => (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant='ghost' size='sm' className='h-9 w-9 p-0'>
              <Ellipsis className='size-3.5' />
              <span className='sr-only'>{t('columns.actions')}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-36'>
            <DropdownMenuItem onClick={() => setSelectedUserId(user.id)}>
              <Eye className='me-sm size-3.5' />
              {t('actions.view')}
            </DropdownMenuItem>
            {user.status !== UserStatus.SUSPENDED && user.status !== UserStatus.BLOCKED && (
              <DropdownMenuItem
                className='text-orange-600'
                onClick={() => openAction(user, 'suspend')}
              >
                <UserX className='me-sm size-3.5' />
                {t('actions.suspend')}
              </DropdownMenuItem>
            )}
            {(user.status === UserStatus.SUSPENDED || user.status === UserStatus.PENDING) && (
              <DropdownMenuItem
                className='text-emerald-600'
                onClick={() => openAction(user, 'activate')}
              >
                <UserCheck className='me-sm size-3.5' />
                {t('actions.activate')}
              </DropdownMenuItem>
            )}
            {user.status !== UserStatus.BLOCKED && (
              <DropdownMenuItem className='text-rose-600' onClick={() => openAction(user, 'block')}>
                <UserX className='me-sm size-3.5' />
                {t('actions.block')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className='text-rose-700' onClick={() => openAction(user, 'delete')}>
              <Trash2 className='me-sm size-3.5' />
              {t('actions.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  const overviewStats = [
    {
      label: t('totalUsers'),
      value: overview?.totalUsers ?? total,
      icon: Users,
      color: 'text-indigo-600',
    },
    {
      label: t('activeLast30Days'),
      value: overview?.activeUsers ?? 0,
      icon: UserCheck,
      color: 'text-emerald-600',
    },
    {
      label: t('suspendedUsers'),
      value: overview?.suspendedUsers ?? 0,
      icon: UserX,
      color: 'text-orange-600',
    },
    {
      label: t('pendingUsers'),
      value: overview?.pendingUsers ?? 0,
      icon: Clock,
      color: 'text-amber-600',
    },
  ];

  return (
    <div className='space-y-xl'>
      {/* Header + Stats */}
      <div className='flex flex-col gap-lg sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h1 className='text-xl font-bold tracking-tight'>{t('title')}</h1>
          <p className='mt-xxs text-sm text-muted-foreground'>{t('description')}</p>
        </div>
        <div className='flex flex-wrap gap-md'>
          {overviewStats.map(stat => {
            const Icon = stat.icon;
            return (
              <div
                key={stat.label}
                className='flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-md py-1.5'
              >
                <Icon className={`size-3.5 ${stat.color}`} />
                <span className='text-xs font-semibold tabular-nums'>{stat.value}</span>
                <span className='text-xs text-muted-foreground'>{stat.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Table */}
      <AdminDataTable
        columns={columns}
        data={users}
        isLoading={isLoading}
        page={params.page ?? 1}
        totalPages={totalPages}
        total={total}
        onPageChange={p => setParams(prev => ({ ...prev, page: p }))}
        searchValue={searchInput}
        searchPlaceholder={t('searchPlaceholder')}
        onSearchChange={handleSearchChange}
        filterSlot={
          <>
            <Select value={params.role ?? 'all'} onValueChange={handleRoleFilter}>
              <SelectTrigger className='h-7 w-28 text-xs'>
                <SelectValue placeholder={t('filterRole')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>{t('allRoles')}</SelectItem>
                <SelectItem value={UserRole.CONSUMER}>{tCommon('badges.role.consumer')}</SelectItem>
                <SelectItem value={UserRole.MERCHANT}>{tCommon('badges.role.merchant')}</SelectItem>
                <SelectItem value={UserRole.ADMIN}>{tCommon('badges.role.admin')}</SelectItem>
                <SelectItem value={UserRole.MODERATOR}>
                  {tCommon('badges.role.moderator')}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select value={params.status ?? 'all'} onValueChange={handleStatusFilter}>
              <SelectTrigger className='h-7 w-28 text-xs'>
                <SelectValue placeholder={t('filterStatus')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>{t('allStatuses')}</SelectItem>
                <SelectItem value={UserStatus.ACTIVE}>{tCommon('badges.user.active')}</SelectItem>
                <SelectItem value={UserStatus.PENDING}>{tCommon('badges.user.pending')}</SelectItem>
                <SelectItem value={UserStatus.SUSPENDED}>
                  {tCommon('badges.user.suspended')}
                </SelectItem>
                <SelectItem value={UserStatus.BLOCKED}>{tCommon('badges.user.blocked')}</SelectItem>
              </SelectContent>
            </Select>
          </>
        }
        emptyIcon={Users}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyDescription')}
      />

      {/* ── User Detail Sheet ─────────────────────────────────────────────── */}
      <Sheet open={!!selectedUserId} onOpenChange={open => !open && setSelectedUserId(null)}>
        {/* w-full overrides the sm:max-w-sm from sheetVariants; xl gives 560 px */}
        <SheetContent className='w-full overflow-y-auto sm:max-w-xl'>
          {/* Always-present title satisfies Radix a11y requirement */}
          <SheetTitle className='sr-only'>{t('detail.title')}</SheetTitle>

          {loadingDetail ? (
            <AdminDetailSheetSkeleton />
          ) : isUserDetailError || !selectedUser ? (
            /* ── Error / empty state ── */
            <div className='flex flex-col items-center justify-center gap-md py-5xl text-center'>
              <CircleAlert className='size-10 text-muted-foreground/40' />
              <p className='text-sm font-medium'>{t('detail.loadFailed')}</p>
              <p className='max-w-[220px] text-xs text-muted-foreground'>
                {userDetailFailure?.message ?? t('detail.loadFailedBody')}
              </p>
              <FailureReference reference={userDetailFailure?.reference ?? null} />
              <Button variant='outline' size='sm' onClick={() => void refetchUser()}>
                {tCommon('retry')}
              </Button>
            </div>
          ) : (
            /* ── Main content ── */
            <div className='space-y-0'>
              {/* Header — bleeds to sheet edges via negative margins */}
              <div className='-mx-2xl -mt-2xl mb-0 border-b border-border/60 bg-muted/20 px-2xl pb-xl pt-xl pe-14'>
                <div className='flex items-start gap-lg'>
                  <Avatar className='size-16 shrink-0'>
                    <AvatarImage
                      src={
                        resolveProfileImage(selectedUser.profileImage, selectedUser.avatar) ??
                        undefined
                      }
                    />
                    <AvatarFallback className='text-base font-semibold'>
                      {getInitials(selectedUser.firstName, selectedUser.lastName)}
                    </AvatarFallback>
                  </Avatar>

                  <div className='min-w-0 flex-1 space-y-xs'>
                    <p className='text-base font-semibold leading-tight'>
                      {selectedUser.firstName} {selectedUser.lastName}
                    </p>
                    <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                      <Mail className='size-3 shrink-0' />
                      <span className='truncate'>{selectedUser.email}</span>
                    </div>
                    {selectedUser.phoneNumber && (
                      <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                        <Phone className='size-3 shrink-0' />
                        <span>{selectedUser.phoneNumber}</span>
                      </div>
                    )}
                    <div className='flex flex-wrap gap-1.5 pt-xs'>
                      <StatusBadge status={selectedUser.role} variant='role' />
                      <StatusBadge status={selectedUser.status} variant='user' />
                    </div>
                  </div>
                </div>
              </div>

              {/* Tabs — also bleed to edges */}
              <Tabs defaultValue='overview' className='-mx-2xl'>
                <TabsList className='h-9 w-full rounded-none border-b border-border/60 bg-transparent px-0'>
                  <TabsTrigger
                    value='overview'
                    className='h-full flex-1 rounded-none border-b-2 border-transparent text-xs shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none'
                  >
                    {t('detail.tabs.overview')}
                  </TabsTrigger>
                  <TabsTrigger
                    value='activity'
                    className='h-full flex-1 rounded-none border-b-2 border-transparent text-xs shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none'
                  >
                    {t('detail.tabs.activity')}
                  </TabsTrigger>
                  <TabsTrigger
                    value='actions'
                    className='h-full flex-1 rounded-none border-b-2 border-transparent text-xs shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none'
                  >
                    {t('detail.tabs.actions')}
                  </TabsTrigger>
                </TabsList>

                {/* ── Overview tab ── */}
                <TabsContent value='overview' className='mt-0 space-y-xl px-2xl py-xl'>
                  {/* Identity */}
                  <section className='space-y-md'>
                    <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      {t('detail.identity')}
                    </h3>
                    <div className='space-y-2.5'>
                      <InfoRow
                        icon={Mail}
                        label={t('detail.email')}
                        value={selectedUser.email}
                        badge={<VerifiedBadge ok={selectedUser.isEmailVerified} />}
                      />
                      <InfoRow
                        icon={Phone}
                        label={t('detail.phone')}
                        value={selectedUser.phoneNumber ?? '—'}
                        badge={
                          selectedUser.phoneNumber ? (
                            <VerifiedBadge ok={selectedUser.isPhoneVerified} />
                          ) : undefined
                        }
                      />
                      {/* User ID row */}
                      <div className='flex items-center justify-between gap-lg'>
                        <div className='flex items-center gap-1.5 text-muted-foreground'>
                          <Hash className='size-3 shrink-0' />
                          <span className='text-xs'>{t('detail.userId')}</span>
                        </div>
                        <div className='flex items-center gap-1.5'>
                          <span className='font-mono text-[11px] text-muted-foreground'>
                            …{selectedUser.id.slice(-12)}
                          </span>
                          <button
                            onClick={() => void navigator.clipboard.writeText(selectedUser.id)}
                            className='text-muted-foreground transition-colors hover:text-foreground'
                            aria-label={t('detail.copyUserId')}
                          >
                            <Copy className='size-3' />
                          </button>
                        </div>
                      </div>
                    </div>
                  </section>

                  <Separator />

                  {/* Account */}
                  <section className='space-y-md'>
                    <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      {t('detail.account')}
                    </h3>
                    <div className='space-y-2.5'>
                      <InfoRow
                        icon={Calendar}
                        label={t('detail.memberSince')}
                        value={fmt.date(selectedUser.createdAt) ?? MISSING_COUNT}
                      />
                      <InfoRow
                        icon={LogIn}
                        label={t('detail.lastLogin')}
                        value={
                          (selectedUser.lastLoginAt && fmt.relative(selectedUser.lastLoginAt)) ||
                          t('detail.neverLoggedIn')
                        }
                      />
                      <InfoRow
                        icon={Calendar}
                        label={t('detail.profileUpdated')}
                        value={fmt.relative(selectedUser.updatedAt) ?? MISSING_COUNT}
                      />
                    </div>
                  </section>

                  <Separator />

                  {/* Verification cards */}
                  <section className='space-y-md'>
                    <h3 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      {t('detail.verification')}
                    </h3>
                    <div className='grid grid-cols-2 gap-sm'>
                      <VerificationCard
                        label={t('detail.email')}
                        ok={selectedUser.isEmailVerified}
                        icon={Mail}
                      />
                      <VerificationCard
                        label={t('detail.phone')}
                        ok={selectedUser.isPhoneVerified}
                        icon={Phone}
                      />
                    </div>
                  </section>
                </TabsContent>

                {/* ── Activity tab ── */}
                <TabsContent value='activity' className='mt-0 px-2xl py-xl'>
                  {loadingActivity ? (
                    <div className='space-y-md'>
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} className='h-14 rounded-lg' />
                      ))}
                    </div>
                  ) : userActivity ? (
                    <div className='space-y-xl'>
                      {/* Summary stats grid */}
                      <div className='grid grid-cols-2 gap-sm'>
                        {[
                          {
                            label: t('detail.totalActions'),
                            value: userActivity.summary.totalActions,
                            icon: Activity,
                          },
                          {
                            label: t('detail.statusChanges'),
                            value: userActivity.summary.statusChanges,
                            icon: UserX,
                          },
                          {
                            label: t('detail.logins'),
                            value: userActivity.summary.loginAttempts,
                            icon: LogIn,
                          },
                          {
                            label: t('detail.activityScore'),
                            value: userActivity.summary.activityScore,
                            icon: Shield,
                          },
                        ].map(({ label, value, icon: Icon }) => (
                          <div
                            key={label}
                            className='rounded-lg border border-border/60 bg-card p-md text-center'
                          >
                            <Icon className='mx-auto mb-1.5 size-4 text-muted-foreground' />
                            <p className='text-xl font-bold tabular-nums'>{value}</p>
                            <p className='text-[10px] leading-tight text-muted-foreground'>
                              {label}
                            </p>
                          </div>
                        ))}
                      </div>

                      {/* Risk + Trend */}
                      <div className='grid grid-cols-2 gap-sm'>
                        <div className='rounded-lg border border-border/60 bg-muted/30 p-md'>
                          <p className='mb-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground'>
                            <ShieldAlert className='size-3' />
                            {t('detail.riskScore')}
                          </p>
                          <p
                            className={`text-2xl font-bold tabular-nums ${
                              userActivity.metrics.riskScore > 60
                                ? 'text-destructive'
                                : userActivity.metrics.riskScore > 30
                                  ? 'text-warning'
                                  : 'text-success'
                            }`}
                          >
                            {userActivity.metrics.riskScore}
                            <span className='text-xs font-normal text-muted-foreground'>/100</span>
                          </p>
                        </div>
                        <div className='rounded-lg border border-border/60 bg-muted/30 p-md'>
                          <p className='mb-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground'>
                            {userActivity.metrics.activityTrend === 'increasing' ? (
                              <TrendingUp className='size-3 text-emerald-600' />
                            ) : userActivity.metrics.activityTrend === 'decreasing' ? (
                              <TrendingDown className='size-3 text-rose-600' />
                            ) : (
                              <Minus className='size-3' />
                            )}
                            {t('detail.activityTrend')}
                          </p>
                          <p
                            className={`text-sm font-semibold ${
                              userActivity.metrics.activityTrend === 'increasing'
                                ? 'text-emerald-600'
                                : userActivity.metrics.activityTrend === 'decreasing'
                                  ? 'text-rose-600'
                                  : 'text-muted-foreground'
                            }`}
                          >
                            {t(`detail.trend.${userActivity.metrics.activityTrend}`)}
                          </p>
                          <p className='mt-xxs text-[10px] text-muted-foreground'>
                            {t('detail.averagePerDay', {
                              value: fmt.decimal(userActivity.metrics.averageActionsPerDay, 1),
                            })}
                          </p>
                        </div>
                      </div>

                      {/* Extra metadata */}
                      <div className='space-y-sm rounded-lg border border-border/60 bg-muted/20 p-md text-xs'>
                        {mostActiveDay && (
                          <div className='flex justify-between'>
                            <span className='text-muted-foreground'>
                              {t('detail.mostActiveDay')}
                            </span>
                            <span className='font-medium'>{fmt.date(mostActiveDay)}</span>
                          </div>
                        )}
                        {userActivity.summary.lastActivity && (
                          <div className='flex justify-between'>
                            <span className='text-muted-foreground'>
                              {t('detail.lastActivity')}
                            </span>
                            <span className='font-medium'>
                              {fmt.relative(userActivity.summary.lastActivity) ?? MISSING_COUNT}
                            </span>
                          </div>
                        )}
                        <div className='flex justify-between'>
                          <span className='text-muted-foreground'>{t('detail.accountAge')}</span>
                          <span className='font-medium'>
                            {t('detail.days', { count: userActivity.summary.accountAge })}
                          </span>
                        </div>
                        <div className='flex justify-between'>
                          <span className='text-muted-foreground'>{t('detail.totalEvents')}</span>
                          <span className='font-medium tabular-nums'>
                            {userActivity.totalEvents}
                          </span>
                        </div>
                        <div className='flex justify-between'>
                          <span className='text-muted-foreground'>
                            {t('detail.analysisPeriod')}
                          </span>
                          <span className='font-medium'>
                            {t('detail.days', { count: userActivity.period.days })}
                          </span>
                        </div>
                      </div>

                      {/* Event timeline */}
                      {userActivity.recentEvents.length > 0 && (
                        <div className='space-y-sm'>
                          <h4 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                            {t('detail.recentEvents')}
                          </h4>
                          <div className='divide-y divide-border/40 overflow-hidden rounded-lg border border-border/60'>
                            {userActivity.recentEvents.map((ev, i) => {
                              const Icon =
                                ev.type === 'login'
                                  ? LogIn
                                  : ev.type === 'admin_action'
                                    ? ShieldAlert
                                    : ev.type === 'status_change'
                                      ? UserX
                                      : ev.type === 'security_event'
                                        ? Shield
                                        : Activity;
                              const dotColor =
                                ev.severity === 'critical'
                                  ? 'bg-rose-100 text-rose-600'
                                  : ev.severity === 'high'
                                    ? 'bg-orange-100 text-orange-600'
                                    : ev.severity === 'medium'
                                      ? 'bg-amber-100 text-amber-600'
                                      : 'bg-muted text-muted-foreground';
                              return (
                                <div key={i} className='flex items-start gap-2.5 px-md py-2.5'>
                                  <span
                                    className={`mt-xxs shrink-0 rounded-full p-1.5 ${dotColor}`}
                                  >
                                    <Icon className='size-3' />
                                  </span>
                                  <div className='min-w-0 flex-1'>
                                    <p className='text-xs font-medium leading-snug'>
                                      {ev.description}
                                    </p>
                                    <p className='mt-xxs text-[10px] text-muted-foreground'>
                                      {t(`detail.eventType.${ev.type}`)} ·{' '}
                                      {fmt.relative(ev.timestamp) ?? MISSING_COUNT}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Audit trail */}
                      {userActivity.auditTrail.length > 0 && (
                        <div className='space-y-sm'>
                          <h4 className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                            {t('detail.auditTrail')}
                          </h4>
                          <div className='divide-y divide-border/40 overflow-hidden rounded-lg border border-border/60'>
                            {userActivity.auditTrail.slice(0, 6).map((ev, i) => (
                              <div key={ev.id ?? i} className='px-md py-2.5'>
                                <div className='flex items-start justify-between gap-sm'>
                                  <p className='text-xs font-medium leading-snug'>
                                    {ev.description}
                                  </p>
                                  <span className='shrink-0 text-[10px] text-muted-foreground'>
                                    {fmt.relative(ev.timestamp) ?? MISSING_COUNT}
                                  </span>
                                </div>
                                {ev.adminEmail && (
                                  <p className='mt-xxs text-[10px] text-muted-foreground'>
                                    {t('detail.byAdmin', { email: ev.adminEmail })}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Empty events fallback */}
                      {userActivity.recentEvents.length === 0 &&
                        userActivity.auditTrail.length === 0 && (
                          <div className='flex flex-col items-center gap-md py-4xl text-center'>
                            <Activity className='size-8 text-muted-foreground/40' />
                            <p className='text-sm text-muted-foreground'>
                              {t('detail.noActivity')}
                            </p>
                          </div>
                        )}
                    </div>
                  ) : (
                    <div className='flex flex-col items-center gap-md py-3xl text-center'>
                      <Activity className='size-10 text-muted-foreground/40' />
                      <p className='text-sm text-muted-foreground'>{t('detail.noActivityData')}</p>
                    </div>
                  )}
                </TabsContent>

                {/* ── Actions tab ── */}
                <TabsContent value='actions' className='mt-0 px-2xl py-xl'>
                  <div className='space-y-xl'>
                    <p className='text-xs text-muted-foreground'>{t('detail.actionsNote')}</p>

                    <div className='space-y-sm'>
                      {selectedUser.status !== UserStatus.SUSPENDED &&
                        selectedUser.status !== UserStatus.BLOCKED && (
                          <AdminActionRow
                            label={t('detail.suspendUser')}
                            description={t('detail.suspendUserDesc')}
                            colorClass='text-orange-700'
                            borderClass='border-orange-200 hover:bg-orange-50/60'
                            onClick={() => openAction(selectedUser, 'suspend')}
                          />
                        )}
                      {(selectedUser.status === UserStatus.SUSPENDED ||
                        selectedUser.status === UserStatus.PENDING) && (
                        <AdminActionRow
                          label={t('detail.activateUser')}
                          description={t('detail.activateUserDesc')}
                          colorClass='text-emerald-700'
                          borderClass='border-emerald-200 hover:bg-emerald-50/60'
                          onClick={() => openAction(selectedUser, 'activate')}
                        />
                      )}
                      {selectedUser.status !== UserStatus.BLOCKED && (
                        <AdminActionRow
                          label={t('detail.blockUser')}
                          description={t('detail.blockUserDesc')}
                          colorClass='text-rose-700'
                          borderClass='border-rose-200 hover:bg-rose-50/60'
                          onClick={() => openAction(selectedUser, 'block')}
                        />
                      )}
                    </div>

                    <Separator />

                    <div className='space-y-md rounded-lg border border-destructive/20 bg-destructive/5 p-lg'>
                      <div>
                        <p className='text-xs font-semibold text-destructive'>
                          {t('detail.dangerZone')}
                        </p>
                        <p className='mt-xxs text-xs text-muted-foreground'>
                          {t('detail.dangerZoneBody')}
                        </p>
                      </div>
                      <Button
                        variant='outline'
                        size='sm'
                        className='w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive'
                        onClick={() => openAction(selectedUser, 'delete')}
                      >
                        <Trash2 className='me-1.5 size-3.5' />
                        {t('detail.deleteAccount')}
                      </Button>
                    </div>
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Confirm Dialog */}
      {actionDialog && (
        <ConfirmActionDialog
          open={actionDialog.open}
          onOpenChange={open => !open && setActionDialog(null)}
          title={t(
            `confirm${actionDialog.type.charAt(0).toUpperCase() + actionDialog.type.slice(1)}.title` as Parameters<
              typeof t
            >[0],
          )}
          description={t(
            `confirm${actionDialog.type.charAt(0).toUpperCase() + actionDialog.type.slice(1)}.description` as Parameters<
              typeof t
            >[0],
          )}
          confirmLabel={t(`actions.${actionDialog.type}` as Parameters<typeof t>[0])}
          variant={
            actionDialog.type === 'block' || actionDialog.type === 'delete'
              ? 'danger'
              : actionDialog.type === 'suspend'
                ? 'warning'
                : 'default'
          }
          isLoading={updateStatus.isPending || deleteUser.isPending}
          onConfirm={handleConfirmAction}
          reasonConfig={{
            label: t(
              `confirm${actionDialog.type.charAt(0).toUpperCase() + actionDialog.type.slice(1)}.reasonLabel` as Parameters<
                typeof t
              >[0],
            ),
            placeholder: t(
              `confirm${actionDialog.type.charAt(0).toUpperCase() + actionDialog.type.slice(1)}.reasonPlaceholder` as Parameters<
                typeof t
              >[0],
            ),
            required: true,
          }}
        />
      )}
    </div>
  );
}
