/**
 * What the queue lets reach Sentry about a write, through the real Logger.
 *
 * A Logger.info / warn call is a Sentry breadcrumb once crash reporting is on
 * (utils/logger), attached to the next event: the queue's own "refused" event
 * among them. The queue id is `REVIEW_SUBMIT:<orderId>` or
 * `FAVORITE_TOGGLE:<offerId>`, and neither scrubber removes it (sentryScrub
 * redacts credentials and contact data, not ids). It used to be logged at warn
 * on every refusal, retry and refused enqueue, so the order a review was about
 * reached Sentry next to the event that promised "never the payload or the id".
 *
 * Real: the queue, the Logger and the Sentry scrubbers. Captured: what the
 * Logger hands to Sentry (`addBreadcrumb`, `captureMessage`), passed through
 * the same `beforeBreadcrumb` / `beforeSend` the app installs, as the SDK
 * would before sending.
 */

import * as Sentry from '@sentry/react-native';
import { AxiosError } from 'axios';

import { createMemoryStore } from '@/storage/keyValueStore';
import { installTestStorage, memoryStores, READY_HEALTH } from '@/test-utils/storageFixtures';
import { scrubBreadcrumb, scrubEvent } from '@/utils/sentryScrub';

import { offlineWriteQueue } from '../OfflineWriteQueue';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

// Crash reporting on, as in a release build: the Logger hands its info and
// warn calls to Sentry as breadcrumbs.
jest.mock('@/config/environment', () => {
  const actual = jest.requireActual<typeof import('@/config/environment')>('@/config/environment');
  return {
    ...actual,
    environment: {
      ...actual.environment,
      monitoring: { ...actual.environment.monitoring, enableCrashlytics: true },
    },
  };
});
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));

const ORDER = 'order-7f3a91';
const COMMENT = 'Livré au 12 rue des Oliviers';
const OFFER = '650000000000000000000009';

/** An API refusal as apiClient rejects it for a 4xx: the raw AxiosError. */
function refusal(status: number, code?: string): AxiosError {
  const config = { url: '/reviews', method: 'post', headers: {} } as InternalAxiosRequestConfig;
  const response: AxiosResponse = {
    data: { status, ...(code !== undefined ? { code } : {}), message: 'Refusé' },
    status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    config,
    null,
    response,
  );
}

/** Everything the app hands to Sentry, scrubbed as the SDK would scrub it. */
function sentToSentry(): string {
  const breadcrumbs = jest
    .mocked(Sentry.addBreadcrumb)
    .mock.calls.map(([crumb]) => scrubBreadcrumb(crumb));
  const events = jest
    .mocked(Sentry.captureMessage)
    .mock.calls.map(([message, context]) =>
      scrubEvent({ message, ...(typeof context === 'object' ? context : {}) } as never),
    );
  return JSON.stringify({ breadcrumbs, events });
}

function queueReview(): void {
  offlineWriteQueue.enqueue({
    id: `REVIEW_SUBMIT:${ORDER}`,
    type: 'REVIEW_SUBMIT',
    payload: {
      orderId: ORDER,
      establishmentId: 'est-1',
      overallRating: 2,
      comment: COMMENT,
    } as never,
  });
}

beforeEach(() => {
  installTestStorage(READY_HEALTH, memoryStores({ app: createMemoryStore() }));
  offlineWriteQueue.setOwner('user-1');
  jest.mocked(Sentry.addBreadcrumb).mockClear();
  jest.mocked(Sentry.captureMessage).mockClear();
});

afterEach(() => {
  offlineWriteQueue.setOwner(null);
});

describe('what reaches Sentry about a queued write', () => {
  it('a refused review: its type, status and code, never the order or the text', async () => {
    offlineWriteQueue.registerHandler('REVIEW_SUBMIT', () =>
      Promise.reject(refusal(403, 'REVIEW_ORDER_NOT_YOURS')),
    );
    queueReview();

    await offlineWriteQueue.flush();

    const sent = sentToSentry();
    // Something did reach Sentry, so the absences below are not vacuous.
    expect(sent).toContain('Refused for good');
    expect(sent).toContain('REVIEW_SUBMIT');
    expect(sent).toContain('403');
    expect(sent).not.toContain(ORDER);
    expect(sent).not.toContain(COMMENT);
  });

  it('a review kept for a later flush (503) leaves no order id behind', async () => {
    offlineWriteQueue.registerHandler('REVIEW_SUBMIT', () => Promise.reject(refusal(503)));
    queueReview();

    await offlineWriteQueue.flush();

    const sent = sentToSentry();
    expect(sent).toContain('will retry');
    expect(sent).not.toContain(ORDER);
  });

  it('a review already in (409 REVIEW_ALREADY_EXISTS) leaves no order id behind', async () => {
    offlineWriteQueue.registerHandler(
      'REVIEW_SUBMIT',
      () => Promise.reject(refusal(409, 'REVIEW_ALREADY_EXISTS')),
      { alreadyDone: ['REVIEW_ALREADY_EXISTS'] },
    );
    queueReview();

    await offlineWriteQueue.flush();

    const sent = sentToSentry();
    expect(sent).toContain('Already done');
    expect(sent).not.toContain(ORDER);
  });

  it('a write refused at the tap (no account signed in) leaves no offer id behind', () => {
    offlineWriteQueue.setOwner(null);

    const result = offlineWriteQueue.enqueue({
      id: `FAVORITE_TOGGLE:${OFFER}`,
      type: 'FAVORITE_TOGGLE',
      payload: { favoriteType: 'offer', offerId: OFFER, isFavorite: true },
    });

    expect(result).toBe('not-saved');
    const sent = sentToSentry();
    expect(sent).toContain('no account signed in');
    expect(sent).not.toContain(OFFER);
  });
});
