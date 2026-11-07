/**
 * TanStack Query Client Configuration
 * Mobile-optimized settings for React Native
 *
 * Features:
 * - Longer cache times for mobile
 * - Network-aware retries
 * - Stale-while-revalidate strategy
 * - Error handling and logging
 * - TypeScript type safety
 */

import { QueryClient, QueryCache, MutationCache } from '@tanstack/react-query';

import { ErrorHandler, reportableError } from '@/utils/errorHandler';
import { Logger } from '@/utils/logger';

import { Freshness } from './freshness';
import { showsOwnErrorUi } from './mutationMeta';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const getAxiosStatus = (error: unknown): number | undefined => {
  if (!isRecord(error) || !('response' in error) || !isRecord(error['response'])) {
    return undefined;
  }

  const { status } = error['response'] as { status?: unknown };
  return typeof status === 'number' ? status : undefined;
};

/**
 * Mobile-optimized default options
 * Longer cache times and retry logic optimized for mobile networks
 */
const DEFAULT_QUERY_OPTIONS = {
  queries: {
    // Cache Configuration
    gcTime: 1000 * 60 * 60 * 24, // 24 hours (formerly cacheTime)
    staleTime: Freshness.STANDARD,

    // Retry Configuration (network-aware)
    retry: (failureCount: number, error: unknown) => {
      const status = getAxiosStatus(error);

      // Don't retry on 4xx errors (client errors)
      if (status !== undefined && status >= 400 && status < 500) {
        return false;
      }

      // Retry up to 3 times for network errors and 5xx errors
      return failureCount < 3;
    },
    retryDelay: (attemptIndex: number) =>
      // Exponential backoff: 1s, 2s, 4s
      Math.min(1000 * 2 ** attemptIndex, 30000),
    // Refetch Configuration
    refetchOnWindowFocus: true, // Refetch on app focus
    refetchOnReconnect: true, // Refetch when network reconnects
    refetchOnMount: true, // Refetch on component mount

    // Network Mode
    networkMode: 'online' as const, // Only fetch when online

    // Structural Sharing (performance optimization)
    structuralSharing: true,

    // Disable automatic refetching intervals by default
    // Omitted as default is already false
    refetchIntervalInBackground: false,
  },

  mutations: {
    // Retry Configuration for mutations
    retry: 1, // Only retry once for mutations
    retryDelay: 1000,

    // Network Mode
    networkMode: 'online' as const,
  },
};

/**
 * Query Cache
 * Centralized cache with error handling and logging
 */
const createQueryCache = (): QueryCache =>
  new QueryCache({
    onError: (error, query) => {
      Logger.error(
        'Query error',
        {
          queryKey: query.queryKey,
          queryHash: query.queryHash,
        },
        reportableError(error),
      );

      // Handle specific error types
      void ErrorHandler.handle(error, {
        context: 'TanStack Query',
        queryKey: query.queryKey,
      });
    },

    // NOTE: no onSuccess / onSettled here, deliberately.
    //
    // These fire for EVERY query in the app, and both logged the same resolution
    // - two log entries per query, each allocating a context object and a
    // timestamp on the JS thread. On a screen resolving ten queries that is
    // twenty allocations before a single pixel changes.
    //
    // They also told us nothing actionable: a successful query is the expected
    // case, and Sentry already receives breadcrumbs on the paths that matter via
    // Logger.error below. Failures are still captured - onError is what carries
    // diagnostic value, so it stays.
  });

/**
 * Mutation Cache
 * Centralized mutation cache with error handling and logging
 */
const createMutationCache = (): MutationCache =>
  new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      Logger.error(
        'Mutation error',
        {
          mutationKey: mutation.options.mutationKey,
        },
        reportableError(error),
      );

      // A caller that shows its own message for this failure opts out of the
      // generic toast (OWN_ERROR_UI_META): one failure, one message.
      if (showsOwnErrorUi(mutation.meta)) return;

      // Handle mutation errors
      void ErrorHandler.handle(error, {
        context: 'TanStack Mutation',
        mutationKey: mutation.options.mutationKey,
      });
    },

    // Mutations are far rarer than queries, so `onSuccess` is affordable here and
    // genuinely useful - it marks the user-intent boundary in a Sentry trail.
    // `onSettled` is dropped: it duplicated onSuccess/onError with no new signal.
    onSuccess: (_data, _variables, _context, mutation) => {
      Logger.info('Mutation success', {
        mutationKey: mutation.options.mutationKey,
      });
    },
  });

/**
 * A query client with the app's caches and defaults. The app holds one
 * (`queryClient`); a test builds its own, so it runs the app's real error
 * handling without sharing the app's cache.
 */
export const createAppQueryClient = (): QueryClient =>
  new QueryClient({
    queryCache: createQueryCache(),
    mutationCache: createMutationCache(),
    defaultOptions: DEFAULT_QUERY_OPTIONS,
  });

/**
 * Create Query Client with mobile-optimized settings
 */
export const queryClient = createAppQueryClient();

/**
 * Query Client Configuration Summary:
 *
 * Cache Strategy:
 * - 24-hour garbage collection time (gcTime)
 * - 5-minute stale time (data fresh for 5 min)
 * - Structural sharing enabled for performance
 *
 * Retry Strategy:
 * - Automatic retry for 5xx errors and network errors
 * - No retry for 4xx client errors
 * - Exponential backoff (1s, 2s, 4s)
 * - Max 3 retries for queries, 1 for mutations
 *
 * Refetch Strategy:
 * - Refetch on app focus (when user returns to app)
 * - Refetch on network reconnection
 * - Refetch on component mount
 *
 * Network Mode:
 * - Only fetch when online
 * - Prevents unnecessary requests when offline
 *
 * Error Handling:
 * - Centralized error logging
 * - Error tracking with context
 * - Integration with app error handler
 */
