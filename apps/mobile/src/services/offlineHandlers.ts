/**
 * Replay handlers for the offline write queue.
 *
 * One module registers every operation, rather than each feature wiring itself
 * up from App.tsx. Two reasons: the registration must happen exactly once and
 * before the first flush, and having it in one place makes "what can this app do
 * offline?" answerable by reading a single file.
 *
 * Adding an operation is two edits — an entry in `QueueOperations` and a handler
 * here — and TypeScript enforces that the handler matches its payload.
 *
 * Imports are static. They used to be `await import()` to keep the feature
 * services out of startup, but App.tsx already requires this module lazily,
 * after the first frame, and both services are thin apiClient wrappers the
 * screens load anyway. What the dynamic import did cost was every test: Jest
 * does not transform it here, so no test could run a real handler, and the
 * favourite replay shipped toggling instead of setting the state the user
 * asked for (`.claude/work/offline-favourite-intent.md`).
 */

import Toast from 'react-native-toast-message';

import { offlineWriteQueue } from './OfflineWriteQueue';

import { favoriteKeys } from '@/features/favorites/hooks/favoriteKeys';
import { favoritesService } from '@/features/favorites/services';
import { reviewsService } from '@/features/offers/services/reviewsService';
import { forgetOrderFlag, REVIEWED_ORDERS_KEY } from '@/features/orders/hooks/useOncePerOrderFlag';
import { REVIEW_ALREADY_DONE_CODES } from '@/features/orders/utils/reviewErrors';
import i18n from '@/i18n';
import { queryClient } from '@/lib/react-query/queryClient';
import { ERROR_TOAST_STAYS } from '@/utils/toastTiming';
import { Logger } from '@/utils/logger';

import type { QueueItem } from './OfflineWriteQueue';

let registered = false;

/**
 * The server refused queued writes for good (offlineReplayOutcome), so what
 * the user did is lost: say so, once for the whole flush. The queue calls this
 * only for the account that queued them, while it is signed in and the app is
 * in the foreground. A favourite's heart showed the queued intent; refetch so
 * it shows what the server holds.
 */
function tellRefused(items: readonly QueueItem[]): void {
  if (items.some(i => i.type === 'FAVORITE_TOGGLE')) {
    void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
  }
  Toast.show({
    type: 'error',
    text1: i18n.t('offlineQueue.notSaved', { count: items.length }),
    text2: i18n.t('offlineQueue.notSavedHint'),
    ...ERROR_TOAST_STAYS,
  });
}

/**
 * Register every queue handler and start listening for connectivity.
 *
 * Idempotent — calling it twice is a no-op, so a remount cannot double-register
 * and replay each queued item more than once.
 */
export function registerOfflineHandlers(): void {
  if (registered) return;
  registered = true;

  offlineWriteQueue.registerHandler('FAVORITE_TOGGLE', async item => {
    const { favoriteType, offerId, offerName, offerImage, isFavorite } = item.payload;
    const type = favoriteType as Parameters<typeof favoritesService.toggleFavorite>[0];

    if (isFavorite === undefined) {
      // Queued by a build that did not record the intent: replay the toggle it
      // meant, as that build would have.
      await favoritesService.toggleFavorite(type, offerId, offerName, offerImage);
    } else {
      await favoritesService.setFavorite(type, offerId, isFavorite, offerName, offerImage);
    }

    // The favourites on screen may be a snapshot from before this write (a
    // refetch on reconnect), and they are kept for a long time. Cancel first:
    // invalidating refetches only the queries a screen is watching, and a
    // fetch still in flight for one no screen watches would land after this
    // write with the older snapshot and count as fresh.
    await queryClient.cancelQueries({ queryKey: favoriteKeys.all });
    void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
  });

  offlineWriteQueue.registerHandler(
    'REVIEW_SUBMIT',
    async item => {
      await reviewsService.createReview(item.payload);
    },
    {
      // The user already has a live review for this order, from this queue
      // (a retry whose first reply was lost) or written elsewhere (another
      // device). One review per order, so this one could never be posted;
      // the order is reviewed either way, so it is removed with nothing said.
      // The same list ReviewModal closes on when it meets this answer live.
      alreadyDone: REVIEW_ALREADY_DONE_CODES,
      // Queuing it marked the order reviewed, which hid "Rate your bag"
      // (OrderDetailsScreen). It was never posted: show the button again.
      revert: item => {
        const { orderId } = item.payload;
        if (orderId !== undefined) forgetOrderFlag(REVIEWED_ORDERS_KEY, orderId);
      },
    },
  );

  offlineWriteQueue.onRefused(tellRefused);

  offlineWriteQueue.startListening();
  Logger.info('[OfflineHandlers] Registered', { operations: ['FAVORITE_TOGGLE', 'REVIEW_SUBMIT'] });
}

/** Stop the connectivity listener. Pairs with the effect that registers. */
export function stopOfflineHandlers(): void {
  offlineWriteQueue.stopListening();
}
