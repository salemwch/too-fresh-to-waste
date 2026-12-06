import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';

import AdminReviewsPage from '../page';

import type { AdminReviewRow } from '@/types/admin';

/**
 * The admin review-moderation page: its loading, error, empty and populated
 * states, the sentence each row shows, and what an approval sends.
 *
 * The rows are shaped like `GET /reviews/moderation/pending|flagged`
 * (reviews.controller.ts -> ReviewsService.findAll): `reviewerId` populated
 * with `_id, firstName, lastName, avatar` (buildReviewerLookup), or null when
 * the account is gone; `establishmentId` populated with its name
 * (buildEstablishmentLookupForReview). `useModerationReviews` unwraps that
 * envelope to `{ rows, total, totalPages }`, which is what is mocked here.
 */

interface QueueState {
  data: { rows: AdminReviewRow[]; total: number; totalPages: number } | undefined;
  isLoading: boolean;
  isError: boolean;
}

let queue: QueueState;
const refetch = jest.fn();
const moderate = jest.fn();
const queueCalls: Array<[string, number]> = [];
/** The page's query string: the dashboard's flagged tile links to `?tab=flagged`. */
let mockSearch = '';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/hooks/use-admin', () => ({
  useModerationReviews: (tab: string, page: number) => {
    queueCalls.push([tab, page]);
    return { ...queue, refetch };
  },
  useModerateReview: () => ({ mutate: moderate, isPending: false }),
}));

const MESSAGES = { en, ar } as const;
type Locale = keyof typeof MESSAGES;
const t = en.adminReviews;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  queueCalls.length = 0;
  mockSearch = '';
  jest.clearAllMocks();
  queue = { data: undefined, isLoading: false, isError: false };
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale = 'en') =>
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

const structured: AdminReviewRow = {
  _id: '66a1b2c3d4e5f6789012ab01',
  overallRating: 5,
  tags: ['food', 'pickup'],
  status: 'pending',
  createdAt: '2026-10-20T10:00:00.000Z',
  reviewerId: { _id: '66a1b2c3d4e5f6789012cd01', firstName: 'Amira', lastName: 'Trabelsi' },
  establishmentId: { _id: '66a1b2c3d4e5f6789012ef01', name: 'Boulangerie Lac' },
};

const legacy: AdminReviewRow = {
  _id: '66a1b2c3d4e5f6789012ab02',
  overallRating: 2,
  tags: [],
  comment: 'Le pain était rassis.',
  status: 'pending',
  createdAt: '2026-10-19T10:00:00.000Z',
  reviewerId: null,
  establishmentId: { _id: '66a1b2c3d4e5f6789012ef02', name: 'Pâtisserie Sfax' },
};

const populated = () => {
  queue = {
    data: { rows: [structured, legacy], total: 2, totalPages: 1 },
    isLoading: false,
    isError: false,
  };
};

describe('AdminReviewsPage', () => {
  it('shows skeleton rows while the queue loads, and no empty state', () => {
    queue = { data: undefined, isLoading: true, isError: false };

    const { container } = renderPage();

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    expect(screen.queryByText(t.empty.pendingTitle)).toBeNull();
    expect(screen.queryByText(t.error.title)).toBeNull();
  });

  it('shows the error state, and retrying refetches', () => {
    queue = { data: undefined, isLoading: false, isError: true };

    renderPage();

    expect(screen.getByText(t.error.title)).toBeInTheDocument();
    expect(screen.queryByText(t.empty.pendingTitle)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t.error.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('shows each queue its own empty state', () => {
    queue = { data: { rows: [], total: 0, totalPages: 1 }, isLoading: false, isError: false };

    renderPage();
    expect(screen.getByText(t.empty.pendingTitle)).toBeInTheDocument();
    expect(screen.queryByText(t.empty.flaggedTitle)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t.tabs.flagged }));

    expect(screen.getByText(t.empty.flaggedTitle)).toBeInTheDocument();
    expect(screen.queryByText(t.empty.pendingTitle)).toBeNull();
  });

  it('starts the other queue at page 1, not at the page reached in this one', () => {
    populated();
    queue = { ...queue, data: { rows: [structured, legacy], total: 60, totalPages: 3 } };

    renderPage();
    fireEvent.click(screen.getByRole('button', { name: en.common.table.nextPage }));
    expect(queueCalls.at(-1)).toEqual(['pending', 2]);

    fireEvent.click(screen.getByRole('button', { name: t.tabs.flagged }));

    expect(queueCalls.at(-1)).toEqual(['flagged', 1]);
  });

  it.each([
    ['tab=flagged', 'flagged'],
    ['', 'pending'],
    ['tab=pending', 'pending'],
    ['tab=unknown', 'pending'],
  ])('opens the queue the link names (?%s opens %s)', (search, tab) => {
    mockSearch = search;
    queue = { data: { rows: [], total: 0, totalPages: 1 }, isLoading: false, isError: false };

    renderPage();

    expect(queueCalls[0]).toEqual([tab, 1]);
    const title = tab === 'flagged' ? t.empty.flaggedTitle : t.empty.pendingTitle;
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  it('lists each review with its sentence, author and shop', () => {
    populated();

    renderPage();

    // Structured: written from rating + highlights in the moderator's language.
    expect(
      screen.getByText('Delicious food and Quick pickup! Really enjoyed this surprise bag.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Amira Trabelsi')).toBeInTheDocument();
    expect(screen.getByText('Boulangerie Lac')).toBeInTheDocument();
    // Legacy: the stored comment, and a deleted author reads as unknown.
    expect(screen.getByText('Le pain était rassis.')).toBeInTheDocument();
    expect(screen.getByText(t.unknownAuthor)).toBeInTheDocument();
    expect(screen.getByLabelText('5 out of 5')).toBeInTheDocument();
  });

  it('writes a structured review in Arabic for an Arabic moderator', () => {
    populated();

    renderPage('ar');

    expect(
      screen.getByText('طعام لذيذ واستلام سريع! أعجبتني هذه السلة المفاجئة كثيرًا.'),
    ).toBeInTheDocument();
  });

  it('approves a review with the status the backend expects and no empty reason', () => {
    populated();

    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: t.approve })[0] as HTMLElement);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: t.approve }));

    expect(moderate).toHaveBeenCalledWith(
      { reviewId: structured._id, payload: { status: 'approved' } },
      expect.anything(),
    );
  });
});
