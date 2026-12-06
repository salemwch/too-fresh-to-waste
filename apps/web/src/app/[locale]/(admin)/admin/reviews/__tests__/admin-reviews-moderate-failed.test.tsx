import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminReviewsPage from '../page';

import type { AdminReviewRow } from '@/types/admin';

/**
 * Approving or rejecting a review that the API refuses (`PATCH
 * /reviews/:id/moderate`): the admin is told (the server's reason and
 * reference, or the page's own line when no answer came) and the dialog
 * stays for another try. It used to stay open in silence.
 */

const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: jest.fn(),
    dismiss: jest.fn(),
  },
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));

const row: AdminReviewRow = {
  _id: '66a1b2c3d4e5f6789012ab01',
  overallRating: 5,
  tags: ['food'],
  status: 'pending',
  createdAt: '2026-10-20T10:00:00.000Z',
  reviewerId: { _id: '66a1b2c3d4e5f6789012cd01', firstName: 'Amira', lastName: 'Trabelsi' },
  establishmentId: { _id: '66a1b2c3d4e5f6789012ef01', name: 'Boulangerie Lac' },
};

const moderate = jest.fn();
jest.mock('@/hooks/use-admin', () => ({
  useModerationReviews: () => ({
    data: { rows: [row], total: 1, totalPages: 1 },
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  }),
  useModerateReview: () => ({ mutate: moderate, isPending: false }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale) =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminReviewsPage />
    </NextIntlClientProvider>,
  );

const approveFirst = (locale: Locale) => {
  const t = MESSAGES[locale].adminReviews;
  fireEvent.click(screen.getAllByRole('button', { name: t.approve })[0] as HTMLElement);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t.approve }));
};

describe('a refused moderation', () => {
  it("shows the server's reason and reference, and keeps the dialog", async () => {
    moderate.mockImplementation((_vars, opts: { onError: (e: unknown) => void }) =>
      opts.onError({
        response: {
          data: { code: 'NOT_FOUND', message: 'This review was removed.', errorId: 'ERR-21' },
        },
      }),
    );
    renderPage('en');

    approveFirst('en');

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith(
      'This review was removed.',
      expect.objectContaining({ description: 'Reference: ERR-21' }),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'no answer: says it was not moderated (%s)',
    async locale => {
      moderate.mockImplementation((_vars, opts: { onError: (e: unknown) => void }) =>
        opts.onError(new Error('Network Error')),
      );
      renderPage(locale);

      approveFirst(locale);

      await waitFor(() =>
        expect(mockToastError).toHaveBeenCalledWith(
          MESSAGES[locale].adminReviews.moderateFailed,
          expect.objectContaining({ description: undefined }),
        ),
      );
    },
  );
});
