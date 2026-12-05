/**
 * The admin establishment sheet when its detail (`GET
 * /admin/establishments/:id`) fails to load. It used to render an empty sheet.
 * A failed load now shows the server's reason, its reference and Retry; only a
 * 404 reads as "not found", with no Retry (there is nothing to load again).
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminEstablishmentDetail } from '@/test-support/admin-establishment-fixtures';
import type { AdminEstablishmentDetail } from '@/types/admin';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let mockPending: AdminEstablishmentDetail;
let mockError: unknown;
const mockRefetch = jest.fn();

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() }),
}));

jest.mock('@/hooks/use-admin', () => {
  const idle = () => ({ data: undefined, isLoading: false, mutate: jest.fn(), isPending: false });
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === '__esModule') return true;
        if (name === 'usePendingApprovals') {
          return () => ({ data: [mockPending], isLoading: false });
        }
        if (name === 'useEstablishmentDetail') {
          return (id: string | null) => ({
            data: undefined,
            isLoading: false,
            isError: id !== null,
            error: mockError,
            refetch: mockRefetch,
          });
        }
        return idle;
      },
    },
  );
});

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockPending = adminEstablishmentDetail({ id: 'est-1', name: 'Boulangerie Lac' });
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function openDetail(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminEstablishmentsPage />
    </NextIntlClientProvider>,
  );
  const t = MESSAGES[locale].dashboard.admin.establishments;
  fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
  return within(screen.getByRole('dialog'));
}

describe('a failed establishment detail load', () => {
  it("shows the server's reason, its reference and Retry", () => {
    mockError = {
      response: {
        status: 500,
        data: { code: 'INTERNAL', message: 'The database is busy.', errorId: 'ERR-71' },
      },
    };
    const sheet = openDetail('en');
    const t = en.dashboard.admin.establishments.detail;

    expect(sheet.getByText(t.loadFailed)).toBeInTheDocument();
    expect(sheet.getByText('The database is busy.')).toBeInTheDocument();
    expect(sheet.getByText('Reference: ERR-71')).toBeInTheDocument();
    expect(sheet.queryByText(t.notFound)).toBeNull();

    fireEvent.click(sheet.getByRole('button', { name: en.common.retry }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it.each(['fr', 'ar'] as const)('no answer: says the load failed (%s)', locale => {
    mockError = new Error('Network Error');
    const sheet = openDetail(locale);
    const t = MESSAGES[locale].dashboard.admin.establishments.detail;

    expect(sheet.getByText(t.loadFailed)).toBeInTheDocument();
    expect(sheet.getByText(t.loadFailedBody)).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: MESSAGES[locale].common.retry })).toBeInTheDocument();
  });

  it('a 404 reads as not found, with no Retry', () => {
    mockError = { response: { status: 404, data: { code: 'NOT_FOUND', errorId: 'ERR-72' } } };
    const sheet = openDetail('en');
    const t = en.dashboard.admin.establishments.detail;

    expect(sheet.getByText(t.notFound)).toBeInTheDocument();
    expect(sheet.getByText(t.notFoundBody)).toBeInTheDocument();
    expect(sheet.queryByRole('button', { name: en.common.retry })).toBeNull();
  });
});
