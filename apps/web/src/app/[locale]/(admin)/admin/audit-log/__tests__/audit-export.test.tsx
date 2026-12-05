/**
 * Export CSV on the audit log. The route needs a date range (start before
 * end, at most 90 days) and answers with a JSON envelope whose `data.data` is
 * the CSV text. The page sent no range (a 400 every time) and, had it
 * answered, would have saved the raw JSON envelope as the .csv file.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';

import AdminAuditLogPage from '../page';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/audit-log',
}));
const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: {
    success: jest.fn(),
    error: (...args: unknown[]) => mockToastError(...args),
    dismiss: jest.fn(),
  },
}));
jest.mock('@/hooks/use-admin', () => ({
  useAuditLogs: () => ({ data: { logs: [], total: 0, totalPages: 1 }, isLoading: false }),
  useAuditStats: () => ({ data: undefined, isRefetchError: false }),
}));
jest.mock('@/services/admin.service', () => ({ adminService: { exportAuditLogs: jest.fn() } }));

const mockExport = adminService.exportAuditLogs as jest.Mock;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const DAY_MS = 86_400_000;
const CSV = 'Timestamp,Admin,Action\n2026-12-01T10:00:00.000Z,ops@example.com,user_suspended\n';

let intlErrors: IntlError[] = [];
let createObjectURL: jest.Mock;
let anchorClick: jest.SpyInstance;
let downloadName: string | null;

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  downloadName = null;
  createObjectURL = jest.fn(() => 'blob:audit');
  Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
  anchorClick = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadName = this.download;
  });
});

afterEach(() => {
  anchorClick.mockRestore();
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminAuditLogPage />
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].adminAuditLog;
}

/** jsdom's Blob has no text(); FileReader reads it the same way. */
function readBlob(blob: Blob): Promise<string> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

function answerWith(data: unknown) {
  mockExport.mockResolvedValue({
    data: {
      success: true,
      data: {
        format: 'csv',
        data,
        dateRange: { startDate: '2026-09-04T00:00:00.000Z', endDate: '2026-12-03T00:00:00.000Z' },
        recordCount: 1,
        exportedAt: '2026-12-03T00:00:00.000Z',
      },
    },
  });
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  it('asks for the last 90 days ending now, as CSV', async () => {
    answerWith(CSV);
    const t = renderPage(locale);
    const before = Date.now();
    fireEvent.click(screen.getByRole('button', { name: t.exportCSV }));
    await waitFor(() => expect(mockExport).toHaveBeenCalledTimes(1));
    const after = Date.now();

    const params = mockExport.mock.calls[0][0] as {
      startDate: string;
      endDate: string;
      format: string;
    };
    expect(params.format).toBe('csv');
    const start = Date.parse(params.startDate);
    const end = Date.parse(params.endDate);
    expect(end).toBeGreaterThanOrEqual(before);
    expect(end).toBeLessThanOrEqual(after);
    // The route refuses a range over 90 days or one that does not move forward.
    expect(end - start).toBe(90 * DAY_MS);
  });

  it('saves the CSV text itself, named after its range', async () => {
    answerWith(CSV);
    const t = renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: t.exportCSV }));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));

    const blob = (createObjectURL.mock.calls[0] as [Blob])[0];
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(await readBlob(blob)).toBe(CSV);
    const { startDate, endDate } = mockExport.mock.calls[0][0] as {
      startDate: string;
      endDate: string;
    };
    expect(downloadName).toBe(
      `audit-logs-${startDate.slice(0, 10)}-to-${endDate.slice(0, 10)}.csv`,
    );
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("a refused export shows the server's reason and reference, and saves nothing", async () => {
    mockExport.mockRejectedValue({
      response: {
        status: 400,
        data: {
          code: 'DATE_RANGE_TOO_LONG',
          message: 'Plage trop longue (90 jours au plus).',
          errorId: 'ERR-400',
        },
      },
    });
    const t = renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: t.exportCSV }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    const [message, options] = mockToastError.mock.calls[0] as [string, { description?: string }];
    expect(message).toBe('Plage trop longue (90 jours au plus).');
    expect(options.description).toContain('ERR-400');
    expect(anchorClick).not.toHaveBeenCalled();
  });

  it('an answer with no CSV text saves nothing and says the export failed', async () => {
    answerWith([{ id: 'log-1' }]);
    const t = renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: t.exportCSV }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError.mock.calls[0][0]).toBe(t.exportFailed);
    expect(anchorClick).not.toHaveBeenCalled();
  });
});
