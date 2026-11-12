import { DriverReportDetailView } from './driver-report-detail';

interface DriverReportPageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * One driver report on its map: `/admin/drivers/reports/view?id=<report id>`.
 *
 * The id is a query parameter rather than a `[id]` segment on purpose: the
 * middleware's static-file exclusion skips any path with a dot in it, so a
 * dynamic admin segment given a dotted value would bypass the edge auth check
 * (`middleware-matcher.test.ts`). A server shell only to read the id;
 * everything on screen is the client view.
 */
export default async function DriverReportPage({ searchParams }: DriverReportPageProps) {
  const { id } = await searchParams;
  return <DriverReportDetailView reportId={typeof id === 'string' ? id : ''} />;
}
