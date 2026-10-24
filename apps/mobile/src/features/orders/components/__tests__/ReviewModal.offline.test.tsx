/**
 * ReviewModal offline: a review is queued and the modal closes, unless the
 * queue refuses it (full, signed out, or a failed write). Then the modal
 * stays open with the review in it and the user is told it was not saved, so
 * nothing they wrote is lost behind a "saved" message.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { ReviewModal } from '../ReviewModal';

const mockEnqueue = jest.fn((..._args: unknown[]): string => 'queued');
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: { enqueue: (...args: unknown[]) => mockEnqueue(...args) },
}));
let mockOffline = true;
jest.mock('@/utils/offlineManager', () => ({
  offlineManager: { isOffline: () => mockOffline },
}));
const mockCreateReview = jest.fn();
jest.mock('@/features/offers/services/reviewsService', () => ({
  reviewsService: { createReview: (...args: unknown[]) => mockCreateReview(...args) },
}));
const mockShowError = jest.fn();
const mockShowSuccess = jest.fn();
jest.mock('@/utils/toast', () => ({
  // The lasting kind (DESIGN.md §13.10); StorageRecoveryBanner.test checks what
  // it shows.
  showErrorToast: (...args: unknown[]) => mockShowError(...args),
  showSuccessToast: (...args: unknown[]) => mockShowSuccess(...args),
}));

function renderModal() {
  const onSuccess = jest.fn();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ReviewModal
          visible
          orderId='order-9'
          establishmentId='est-1'
          onClose={jest.fn()}
          onSuccess={onSuccess}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { onSuccess };
}

function rateAndSubmit(): void {
  // Through i18next, not the bundle: the label is a plural key, so the form
  // for 5 is picked by count rather than read off one fixed entry.
  fireEvent.press(screen.getByLabelText(i18next.t('orders.a11yRateStar', { count: 5 })));
  fireEvent.press(screen.getByText(en.reviews.submit));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockOffline = true;
  mockEnqueue.mockReturnValue('queued');
  mockCreateReview.mockResolvedValue({});
});

describe('ReviewModal while offline', () => {
  it('queues the review, says so and closes', () => {
    const { onSuccess } = renderModal();

    rateAndSubmit();

    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'REVIEW_SUBMIT:order-9', type: 'REVIEW_SUBMIT' }),
    );
    expect(mockShowSuccess).toHaveBeenCalledWith(en.reviews.savedOffline);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(mockCreateReview).not.toHaveBeenCalled();
  });

  it('stays open and says the queue is full when 100 writes already wait', () => {
    mockEnqueue.mockReturnValue('full');
    const { onSuccess } = renderModal();

    rateAndSubmit();

    expect(mockShowError).toHaveBeenCalledWith(en.offlineQueue.full, en.offlineQueue.fullHint);
    expect(mockShowSuccess).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByText(en.reviews.submit)).toBeOnTheScreen();
  });

  it('stays open and says it was not saved when the queue refuses the review', () => {
    mockEnqueue.mockReturnValue('not-saved');
    const { onSuccess } = renderModal();

    rateAndSubmit();

    expect(mockShowError).toHaveBeenCalledWith(
      en.reviews.offlineNotSaved,
      en.reviews.offlineNotSavedHint,
    );
    expect(mockShowSuccess).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByText(en.reviews.submit)).toBeOnTheScreen();
  });
});

/**
 * A review is stars plus highlight tags (.claude/work/structured-reviews.md).
 * The body posted live and the one queued offline come from one builder, so
 * they must be equal, and neither carries text or a field the server derives.
 */
describe('ReviewModal request body', () => {
  function rateTagAndSubmit(): void {
    fireEvent.press(screen.getByLabelText(i18next.t('orders.a11yRateStar', { count: 4 })));
    fireEvent.press(screen.getByText(en.reviews.highlights.foodQuality));
    fireEvent.press(screen.getByText(en.reviews.highlights.sustainability));
    fireEvent.press(screen.getByText(en.reviews.submit));
  }

  const EXPECTED = {
    type: 'order',
    establishmentId: 'est-1',
    orderId: 'order-9',
    overallRating: 4,
    tags: ['food', 'eco'],
  };

  it('posts only rating, tags, ids and type when online', async () => {
    mockOffline = false;
    renderModal();

    rateTagAndSubmit();

    await waitFor(() => expect(mockCreateReview).toHaveBeenCalledTimes(1));
    expect(mockCreateReview.mock.calls[0]?.[0]).toStrictEqual(EXPECTED);
  });

  it('queues exactly the body it would have posted when offline', () => {
    renderModal();

    rateTagAndSubmit();

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const item = mockEnqueue.mock.calls[0]?.[0] as { payload: unknown };
    expect(item.payload).toStrictEqual(EXPECTED);
  });
});
