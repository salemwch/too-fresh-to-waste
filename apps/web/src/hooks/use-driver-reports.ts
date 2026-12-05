import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { adminKeys } from '@/hooks/use-admin';
import { isObjectIdString } from '@/lib/object-id';
import { adminService } from '@/services/admin.service';

import type { DriverReportDetail, DriverReportQuery } from '@/types/admin';

/**
 * Driver reports and failed deliveries, admin side
 * (.claude/work/driver-settlement-rounds-and-reports.md, T6). A report never
 * changes the order; the only write here is "mark reviewed".
 */

/** A report is written once and reviewed once: a minute of staleness costs nothing. */
const REPORTS_STALE_TIME = 60 * 1000;

/** Where one report opens (see the `view` page for why the id is a query param). */
export function driverReportHref(reportId: string): string {
  return `/admin/drivers/reports/view?id=${encodeURIComponent(reportId)}`;
}

/**
 * A report id is a MongoDB ObjectId. Anything else is never sent: an empty id
 * would turn `GET /admin/driver-reports/:id` into the list route.
 */
export function isDriverReportId(value: string): boolean {
  return isObjectIdString(value);
}

export function useDriverReports(params: DriverReportQuery) {
  return useQuery({
    queryKey: adminKeys.driverReports(params),
    queryFn: async () => {
      const res = await adminService.getDriverReports(params);
      const page = {
        rows: res.data.data,
        total: res.data.meta?.total ?? 0,
        totalPages: res.data.meta?.totalPages ?? 1,
      };
      return page;
    },
    staleTime: REPORTS_STALE_TIME,
    // The previous answer is kept as placeholder while the next one loads;
    // the list page reads `isPlaceholderData` and shows its skeleton instead
    // of those rows, which belong to another filter or page.
    placeholderData: keepPreviousData,
  });
}

async function fetchDriverReport(reportId: string): Promise<DriverReportDetail> {
  const res = await adminService.getDriverReport(reportId);
  return res.data.data;
}

export function useDriverReport(reportId: string) {
  return useQuery({
    queryKey: adminKeys.driverReportDetail(reportId),
    queryFn: () => fetchDriverReport(reportId),
    staleTime: REPORTS_STALE_TIME,
    enabled: isDriverReportId(reportId),
  });
}

/**
 * Read a report ahead, on the list row's hover or focus, so the detail opens
 * with its data (performance.md, "No visible wait" 1).
 */
export function usePrefetchDriverReport() {
  const queryClient = useQueryClient();
  return useCallback(
    (reportId: string) =>
      void queryClient.prefetchQuery({
        queryKey: adminKeys.driverReportDetail(reportId),
        queryFn: () => fetchDriverReport(reportId),
        staleTime: REPORTS_STALE_TIME,
      }),
    [queryClient],
  );
}

/**
 * Mark a report reviewed. Every list and detail refetches on success: the row
 * leaves the "open" filter and the detail shows who reviewed it.
 */
export function useReviewDriverReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { reportId: string; adminNote?: string }) => {
      const res = await adminService.reviewDriverReport(input.reportId, input.adminNote);
      return res.data.data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.driverReportsAll() }),
  });
}
