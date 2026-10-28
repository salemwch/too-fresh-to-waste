import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, Icon } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { Logger } from '@/utils/logger';
import { spacingTokens } from '@/design-system/tokens/spacing';

import type { PaymentReturn } from '@/navigation/types';

const { base: sp } = spacingTokens;

/** Path tokens of the backend's return URLs (konnect-order.service `successUrl` / `failUrl`). */
const SUCCESS_TOKEN = 'order-payment-success';
const FAILED_TOKEN = 'order-payment-failed';

/** Loads the WebView keeps for itself. Anything else with a scheme leaves the page. */
const IN_PAGE_SCHEME = /^(https?|about|data|blob):/i;

/**
 * Every URL reaches `onShouldStartLoadWithRequest`. With the default list, a
 * scheme not on it is handed to the OS before that callback runs, so a return
 * URL on any scheme but the one listed would never be seen.
 */
const ORIGIN_WHITELIST: readonly string[] = Object.freeze(['*']);

/**
 * What a navigation inside the payment page means.
 *
 * - `web`: an ordinary page (Konnect's, the bank's 3-D Secure): load it.
 * - `success` / `failed`: the backend's return URL. Matched by its path token
 *   on any non-web scheme, because the scheme is backend configuration
 *   (`toofreshtowaste://` today). A token in the query string does not count.
 * - `external`: another app's link (a bank app, `tel:`, `mailto:`): handed to
 *   the OS, as the WebView does by default.
 */
export type PaymentRedirect = 'web' | 'success' | 'failed' | 'external';

export function classifyPaymentRedirect(url: string): PaymentRedirect {
  if (IN_PAGE_SCHEME.test(url)) return 'web';
  const schemeEnd = url.indexOf(':');
  if (schemeEnd <= 0) return 'web';
  const rest = url.slice(schemeEnd + 1).replace(/^\/+/, '');
  const path = rest.split(/[?#]/, 1)[0] ?? '';
  const segments = path.split('/');
  if (segments.includes(SUCCESS_TOKEN)) return 'success';
  if (segments.includes(FAILED_TOKEN)) return 'failed';
  return 'external';
}

let WebViewComponent: React.ComponentType<Record<string, unknown>> | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  WebViewComponent = require('react-native-webview').default;
} catch {
  Logger.warn(
    '[KonnectPaymentSheet] react-native-webview not available, will use external browser',
  );
}

interface KonnectPaymentSheetProps {
  visible: boolean;
  payUrl: string;
  /**
   * How the customer left the payment page, reported once per page:
   * - `success`: Konnect's success page
   * - `failed`: Konnect's fail page
   * - `closed`: the close button or back, before either page. NOT a failure:
   *   the bank may still be answering. Also used after handing the payment to
   *   an external browser, whose result the app cannot see.
   *
   * None of these is the payment's result. Only the server knows it, which is
   * why the caller confirms with it (usePaymentConfirmation).
   */
  onResult: (result: PaymentReturn) => void;
}

export const KonnectPaymentSheet: React.FC<KonnectPaymentSheetProps> = ({
  visible,
  payUrl,
  onResult,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  // One result per payment page: a return URL that loads twice, or a close
  // tapped while the success redirect is being handled, must not navigate twice.
  const reported = useRef(false);
  useEffect(() => {
    reported.current = false;
  }, [payUrl]);

  const report = useCallback(
    (result: PaymentReturn) => {
      if (reported.current) return;
      reported.current = true;
      onResult(result);
    },
    [onResult],
  );

  // Fallback: open in external browser when native WebView module is unavailable.
  // The app cannot see that page's result, so the caller is told "closed":
  // it checks with the server, and confirms or offers to finish paying.
  useEffect(() => {
    if (!visible || !payUrl || WebViewComponent) return;

    let cancelled = false;

    void (async () => {
      try {
        await Linking.openURL(payUrl);
      } catch (err) {
        Logger.error('[KonnectPaymentSheet] Failed to open payment URL', {}, err as Error);
      }
      if (!cancelled) report('closed');
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, payUrl, report]);

  const handleShouldStartLoad = useCallback(
    (event: { url: string }): boolean => {
      const redirect = classifyPaymentRedirect(event.url);
      if (redirect === 'web') return true;

      if (redirect === 'success') {
        Logger.debug('[KonnectPaymentSheet] Payment success redirect detected');
        report('success');
      } else if (redirect === 'failed') {
        Logger.debug('[KonnectPaymentSheet] Payment failure redirect detected');
        report('failed');
      } else {
        Linking.openURL(event.url).catch((err: unknown) => {
          Logger.warn('[KonnectPaymentSheet] Could not open external link', {
            message: err instanceof Error ? err.message : String(err),
          });
        });
      }
      return false;
    },
    [report],
  );

  const handleClose = useCallback(() => report('closed'), [report]);

  const handleLoadEnd = useCallback(() => {
    setIsLoading(false);
  }, []);

  const handleError = useCallback(() => {
    Logger.error('[KonnectPaymentSheet] WebView failed to load payment page');
    setIsLoading(false);
    setLoadError(true);
  }, []);

  const handleRetry = useCallback(() => {
    setLoadError(false);
    setIsLoading(true);
  }, []);

  if (!visible || !payUrl) return null;

  // No native WebView - the effect above opened the browser instead
  if (!WebViewComponent) return null;

  const WebViewEl = WebViewComponent;

  return (
    <Modal
      visible={visible}
      animationType='slide'
      presentationStyle='fullScreen'
      onRequestClose={handleClose}
    >
      {/* barStyle only — see App.tsx: colour/translucency props hit deprecated
          Window APIs and do nothing under edge-to-edge. */}
      {/* The Konnect sheet renders the provider's own page, which is light in
          both themes - so this stays dark-content deliberately rather than
          following the app theme. */}
      <StatusBar barStyle='dark-content' />
      <View style={[styles.container, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={styles.header}>
          <Pressable
            style={styles.closeButton}
            onPress={handleClose}
            accessibilityLabel={t('orders.a11yClosePayment')}
            accessibilityHint={t('common.a11yCloseModalHint')}
            accessibilityRole='button'
            hitSlop={12}
          >
            <Icon name='close' family='Ionicons' size={24} color={TEXT_PRIMARY} />
          </Pressable>
          <Text variant='cardTitle' style={styles.headerTitle} accessibilityRole='header'>
            {t('payment.securePayment')}
          </Text>
          <View style={styles.headerSpacer} />
        </View>

        {/* WebView or Error */}
        {loadError ? (
          <View style={styles.errorContainer}>
            <Icon name='cloud-offline' family='Ionicons' size={48} color={TEXT_SECONDARY} />
            <Text variant='sectionTitle' style={styles.errorTitle}>
              {t('orders.paymentLoadFailed')}
            </Text>
            <Text variant='body.medium' style={styles.errorSubtitle}>
              {t('orders.paymentLoadFailedHint')}
            </Text>
            <Pressable style={styles.retryButton} onPress={handleRetry} accessibilityRole='button'>
              <Text variant='button' style={styles.retryButtonText}>
                {t('common.retry')}
              </Text>
            </Pressable>
          </View>
        ) : (
          <WebViewEl
            key={loadError ? 'retry' : 'initial'}
            source={{ uri: payUrl }}
            style={styles.webview}
            onShouldStartLoadWithRequest={handleShouldStartLoad}
            onLoadEnd={handleLoadEnd}
            onError={handleError}
            javaScriptEnabled
            domStorageEnabled
            originWhitelist={ORIGIN_WHITELIST}
          />
        )}

        {/* Loading overlay */}
        {isLoading && !loadError && (
          <View style={styles.loadingOverlay}>
            <ActivityIndicator size='large' color={BRAND_PRIMARY} />
            <Text variant='body.medium' style={styles.loadingText}>
              {t('orders.loadingPayment')}
            </Text>
          </View>
        )}
      </View>
    </Modal>
  );
};

const BRAND_PRIMARY = colorTokens.base.primary[500];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const SURFACE = '#FFFFFF';
const BORDER_SUBTLE = colorTokens.base.neutral[200];

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: SURFACE,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: sp[3],
    borderBottomWidth: 1,
    borderBottomColor: BORDER_SUBTLE,
    backgroundColor: SURFACE,
  },
  closeButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: colorTokens.base.neutral[100],
  },
  headerTitle: {
    color: TEXT_PRIMARY,
  },
  headerSpacer: {
    width: 36,
  },
  webview: {
    flex: 1,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    top: 60,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SURFACE,
  },
  loadingText: {
    marginTop: sp[3],
    color: TEXT_SECONDARY,
  },
  errorContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: sp[3],
  },
  errorTitle: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
  },
  errorSubtitle: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 8,
    paddingHorizontal: 24,
    paddingVertical: sp[3],
    borderRadius: 12,
    backgroundColor: BRAND_PRIMARY,
  },
  retryButtonText: {
    color: '#FFFFFF',
  },
});
