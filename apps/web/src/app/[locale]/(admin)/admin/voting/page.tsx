'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@foodwaste/ui';
import { Button } from '@foodwaste/ui';
import { Plus, RefreshCw, Vote, ChartColumn, Trophy } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { votingAdminService } from '@/services/voting.service';
import type { VotingCycleRow } from '@/types/voting';
import { CycleTable } from '@/components/dashboard/admin/voting/CycleTable';
import {
  CycleFormDialog,
  type CycleFormSubmission,
} from '@/components/dashboard/admin/voting/CycleFormDialog';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { toastFailure } from '@/lib/failure-toast';
import { actionErrorToast } from '@/lib/action-error-toast';
import { toast } from 'sonner';

// ─── Query key factory ────────────────────────────────────────────────────────

const votingKeys = {
  all: ['admin', 'voting'] as const,
  cycles: (page: number, limit: number) => ['admin', 'voting', 'cycles', page, limit] as const,
};

const PAGE_LIMIT = 10;

/** One toast for a failed save, taken down by the next save that goes through. */
const saveError = actionErrorToast('admin-voting-cycle-save-error');

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function VotingAdminPage() {
  const t = useTranslations('adminVoting');
  const failureCopy = useFailureCopy();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCycle, setEditingCycle] = useState<VotingCycleRow | null>(null);

  // ─── Data fetching ────────────────────────────────────────────────────────

  const {
    data: cyclesRes,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: votingKeys.cycles(page, PAGE_LIMIT),
    queryFn: () => votingAdminService.listCycles(page, PAGE_LIMIT),
  });

  const cycles: VotingCycleRow[] = cyclesRes?.data.data ?? [];
  const meta = cyclesRes?.data.meta;
  const total = meta?.total ?? 0;
  const totalPages = meta?.totalPages ?? 1;

  // ─── Mutations ────────────────────────────────────────────────────────────

  const createMutation = useMutation({
    mutationFn: (submission: CycleFormSubmission) =>
      submission.mode === 'update'
        ? votingAdminService.updateCycle(submission.cycleId, submission.payload)
        : votingAdminService.createCycle(submission.payload),
    onSuccess: (_response, submission) => {
      void queryClient.invalidateQueries({ queryKey: votingKeys.all });
      saveError.clear();
      toast.success(submission.mode === 'update' ? t('toast.updated') : t('toast.created'));
      setDialogOpen(false);
      setEditingCycle(null);
    },
    // The server says what it refused (a locked field, a claimed discount) in
    // the page's language; a failure with no answer gets the generic line. It
    // stays until dismissed or until a save goes through: the form is still
    // open with the admin's changes.
    onError: (error: unknown) => {
      const { message, reference } = failureCopy(error, t('toast.error'));
      saveError.show(message, reference);
    },
  });

  const activateMutation = useMutation({
    mutationFn: (id: string) => votingAdminService.activateCycle(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: votingKeys.all });
      toast.success(t('toast.activated'));
    },
    onError: error => toastFailure(failureCopy(error, t('toast.error'))),
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => votingAdminService.archiveCycle(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: votingKeys.all });
      toast.success(t('toast.archived'));
    },
    onError: error => toastFailure(failureCopy(error, t('toast.error'))),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => votingAdminService.deleteCycle(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: votingKeys.all });
      toast.success(t('toast.deleted'));
    },
    onError: error => toastFailure(failureCopy(error, t('toast.error'))),
  });

  // ─── Handlers ─────────────────────────────────────────────────────────────

  function handleCreate() {
    setEditingCycle(null);
    setDialogOpen(true);
  }

  function handleEdit(cycle: VotingCycleRow) {
    setEditingCycle(cycle);
    setDialogOpen(true);
  }

  function handleDialogClose(open: boolean) {
    setDialogOpen(open);
    if (!open) setEditingCycle(null);
  }

  function handleSubmit(submission: CycleFormSubmission) {
    createMutation.mutate(submission);
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className='space-y-xl'>
      {/* Header */}
      <div className='flex flex-col gap-lg sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h1 className='text-xl font-bold tracking-tight'>{t('title')}</h1>
          <p className='mt-xxs text-sm text-muted-foreground'>{t('subtitle')}</p>
        </div>
        <div className='flex items-center gap-sm'>
          <Button
            size='sm'
            variant='outline'
            onClick={() => void refetch()}
            disabled={isFetching}
            className='h-7 px-2.5 text-xs'
          >
            <RefreshCw className={`me-1.5 size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            {t('refresh')}
          </Button>
          <Button size='sm' onClick={handleCreate} className='px-md text-xs'>
            <Plus className='me-1.5 size-3.5' />
            {t('createCycle')}
          </Button>
        </div>
      </div>

      {/* Sub-page navigation */}
      <div className='flex flex-wrap gap-sm'>
        <Link href='/admin/voting/dashboard'>
          <Button size='sm' variant='outline' className='px-md text-xs'>
            <ChartColumn className='me-1.5 size-3.5' />
            {t('liveDashboard')}
          </Button>
        </Link>
        <Link href='/admin/voting/winners'>
          <Button size='sm' variant='outline' className='px-md text-xs'>
            <Trophy className='me-1.5 size-3.5' />
            {t('winnersAndClaims')}
          </Button>
        </Link>
      </div>

      {/* Stats row */}
      <div className='flex flex-wrap gap-md'>
        <div className='flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-md py-1.5'>
          <Vote className='size-3.5 text-primary' />
          <span className='text-xs text-muted-foreground'>
            {t('totalCycles', { count: total })}
          </span>
        </div>
      </div>

      {/* Table card */}
      <Card className='border-border/60'>
        <CardHeader className='pb-md'>
          <CardTitle className='text-sm'>{t('allCycles')}</CardTitle>
          <CardDescription className='text-xs'>
            {t('showing', { shown: cycles.length, total })}
          </CardDescription>
        </CardHeader>
        <CardContent className='p-0'>
          <CycleTable
            cycles={cycles}
            total={total}
            totalPages={totalPages}
            page={page}
            isLoading={isLoading}
            onPageChange={setPage}
            onEdit={handleEdit}
            onActivate={id => activateMutation.mutate(id)}
            onArchive={id => archiveMutation.mutate(id)}
            onDelete={id => deleteMutation.mutate(id)}
          />
        </CardContent>
      </Card>

      {/* Create / Edit dialog */}
      <CycleFormDialog
        open={dialogOpen}
        onOpenChange={handleDialogClose}
        editingCycle={editingCycle}
        onSubmit={handleSubmit}
        isSubmitting={createMutation.isPending}
      />
    </div>
  );
}
