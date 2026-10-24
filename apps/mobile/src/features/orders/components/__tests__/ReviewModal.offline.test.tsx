/**
 * ReviewModal offline: a review is queued and the modal closes, unless the
 * queue refuses it (full, signed out, or a failed write). Then the modal
 * stays open with the review in it and the user is told it was not saved, so
 * nothing they wrote is lost behind a "saved" message.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { categorizeError } from '@/utils/errorCategorization';

import { ReviewModal } from '../ReviewModal';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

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
const mockShowInfo = jest.fn();
jest.mock('@/utils/toast', () => ({
  // The lasting kind (DESIGN.md §13.10); StorageRecoveryBanner.test checks what
  // it shows.
  showErrorToast: (...args: unknown[]) => mockShowError(...args),
  showSuccessToast: (...args: unknown[]) => mockShowSuccess(...args),
  showInfoToast: (...args: unknown[]) => mockShowInfo(...args),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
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

/**
 * A live submit the server refuses. `hasReviewed` is a flag on this phone, not
 * the order's `isRated`, so a second device or a reinstall can submit a review
 * that already exists: that answer means the order is reviewed, and the sheet
 * closes the way the offline replay drops the same answer (offlineHandlers).
 * Every other refusal is said in the user's language and keeps the sheet open
 * with the stars still picked; only an unknown code, a 5xx or no reply at all
 * gets the generic "could not submit".
 */
describe('ReviewModal online errors', () => {
  const config = { url: '/reviews', headers: {} } as InternalAxiosRequestConfig;

  /** What apiClient rejects with: categorized for no reply and 500/502/503/504. */
  function rejection(status: number | null, code?: string): unknown {
    const response: AxiosResponse | undefined =
      status === null
        ? undefined
        : {
            data: { status, ...(code !== undefined ? { code } : {}), message: 'Refusé' },
            status,
            statusText: '',
            headers: {},
            config,
          };
    const error = new AxiosError(
      status === null ? 'Network Error' : `status ${status}`,
      status === null ? 'ERR_NETWORK' : 'ERR_BAD_REQUEST',
      config,
      null,
      response,
    );
    const categorized = categorizeError(error);
    return categorized.shouldShowOfflineBanner ? categorized : error;
  }

  beforeEach(() => {
    mockOffline = false;
  });

  it('closes as reviewed and says so when the order was already reviewed (409 REVIEW_ALREADY_EXISTS)', async () => {
    mockCreateReview.mockRejectedValue(rejection(409, 'REVIEW_ALREADY_EXISTS'));
    const { onSuccess } = renderModal();

    rateAndSubmit();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(mockShowInfo).toHaveBeenCalledWith(en.reviews.errors.alreadyReviewed);
    expect(mockShowSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText(en.reviews.submitFailed)).toBeNull();
  });

  it.each<[string, number, string]>([
    ['REVIEW_ORDER_NOT_COMPLETED', 400, en.reviews.errors.orderNotCompleted],
    ['REVIEW_ORDER_NOT_YOURS', 403, en.reviews.errors.orderNotYours],
    ['REVIEWER_INACTIVE', 404, en.reviews.errors.reviewerInactive],
    ['REVIEW_OFFER_MISMATCH', 400, en.reviews.errors.offerMismatch],
    ['REVIEW_ESTABLISHMENT_INACTIVE', 400, en.reviews.errors.establishmentInactive],
    ['REVIEW_OWN_ESTABLISHMENT', 403, en.reviews.errors.ownEstablishment],
    ['ORDER_NOT_FOUND', 404, en.reviews.errors.orderNotFound],
    ['OFFER_NOT_FOUND', 404, en.reviews.errors.offerNotFound],
    ['ESTABLISHMENT_NOT_FOUND', 404, en.reviews.errors.establishmentNotFound],
    ['RATE_LIMITED', 429, en.reviews.errors.tooManyAttempts],
    ['TOO_MANY_REQUESTS', 429, en.reviews.errors.tooManyAttempts],
  ])('%s (%i): says why, in the app copy, and stays open', async (code, status, text) => {
    mockCreateReview.mockRejectedValue(rejection(status, code));
    const { onSuccess } = renderModal();

    rateAndSubmit();

    expect(await screen.findByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(en.reviews.submitFailed)).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(mockShowInfo).not.toHaveBeenCalled();
    expect(screen.getByText(en.reviews.submit)).toBeOnTheScreen();
  });

  it.each<[string, number | null, string | undefined]>([
    ['an unknown code', 400, 'VALIDATION_ERROR'],
    ['a 409 that is not "already reviewed"', 409, 'REVIEW_ALREADY_REPORTED'],
    ['a 500', 500, undefined],
    ['a 501 with no code', 501, undefined],
    ['no reply at all', null, undefined],
  ])('%s: the generic message, and stays open', async (_case, status, code) => {
    mockCreateReview.mockRejectedValue(rejection(status, code));
    const { onSuccess } = renderModal();

    rateAndSubmit();

    expect(await screen.findByText(en.reviews.submitFailed)).toBeOnTheScreen();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(mockShowInfo).not.toHaveBeenCalled();
  });

  it('a 429 from a proxy, with no code, is still "too many attempts"', async () => {
    mockCreateReview.mockRejectedValue(rejection(429));
    renderModal();

    rateAndSubmit();

    expect(await screen.findByText(en.reviews.errors.tooManyAttempts)).toBeOnTheScreen();
  });
});
