/**
 * Network Error Event Bus
 *
 * Lightweight pub/sub for broadcasting network errors from ErrorHandler
 * to UI components (e.g., OfflineBanner in RootNavigator).
 *
 * Replaces Alert.alert() for network errors with a non-intrusive banner.
 *
 * It carries an i18n key, not text: the subscriber translates when it renders,
 * so a language switch while the banner is up changes it too.
 *
 * @usage
 * // Publisher (ErrorHandler):
 * networkErrorBus.emit(NETWORK_BANNER_KEY);
 *
 * // Subscriber (RootNavigator):
 * const unsub = networkErrorBus.subscribe((key) => setMessageKey(key));
 * return () => unsub();
 */

type NetworkErrorListener = (messageKey: string) => void;

class NetworkErrorBus {
  private listeners = new Set<NetworkErrorListener>();

  /** Subscribe to network error events. Returns unsubscribe function. */
  subscribe(listener: NetworkErrorListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Emit a network error, as the i18n key of its message, to all subscribers */
  emit(messageKey: string): void {
    this.listeners.forEach(listener => {
      try {
        listener(messageKey);
      } catch {
        // Swallow listener errors to prevent cascading failures
      }
    });
  }
}

export const networkErrorBus = new NetworkErrorBus();
