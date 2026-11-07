import React, { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AppState, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { resetSavedData, retryStorage } from '@/storage/recovery';
import { useStorageHealth } from '@/storage/storageRuntime';
import { Logger } from '@/utils/logger';
import { showErrorToast, showSuccessToast } from '@/utils/toast';

const { base: sp, radius } = spacingTokens;

/**
 * Shown while storage is in recovery (storage/bootstrap): the app runs, but on
 * in-memory stores. Dismissible, so it never blocks the app, and back each time
 * the app returns to the foreground, so it is never gone for the session; the
 * details sheet offers Try again and, behind a confirmation, Reset saved data.
 *
 * When the keystore was what failed (a transient error, or an iOS background
 * start before the first unlock), returning to the foreground also retries on
 * its own: the user should not have to know the keystore is now reachable.
 */
export const StorageRecoveryBanner = memo(() => {
  const health = useStorageHealth();
  const theme = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [dismissed, setDismissed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Which action runs: each spins its own button, and every button waits for it.
  const [running, setRunning] = useState<'retry' | 'reset' | null>(null);
  const busy = running !== null;

  const openDetails = useCallback(() => setDetailsOpen(true), []);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);
  const dismiss = useCallback(() => setDismissed(true), []);

  const onUnlocked = useCallback(() => {
    setDetailsOpen(false);
    showSuccessToast(t('storageRecovery.unlocked'));
    // Items queued before the lock are on disk again; send them now.
    void offlineWriteQueue.flush();
  }, [t]);

  const recoveryReason = health.status === 'recovery' ? health.reason : null;
  useEffect(() => {
    if (recoveryReason === null) return undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      setDismissed(false);
      if (recoveryReason !== 'secure-storage-unavailable') return;
      retryStorage().then(
        result => {
          if (result.status === 'ready') onUnlocked();
        },
        (error: unknown) => {
          Logger.warn('[StorageRecovery] Automatic retry failed', {}, error as Error);
        },
      );
    });
    return () => subscription.remove();
  }, [onUnlocked, recoveryReason]);

  const handleRetry = useCallback(async () => {
    setRunning('retry');
    try {
      const result = await retryStorage();
      if (result.status === 'ready') {
        onUnlocked();
      } else {
        showErrorToast(t('storageRecovery.retryFailed'));
      }
    } catch (error) {
      Logger.error('[StorageRecovery] Retry failed', {}, error as Error);
      showErrorToast(t('storageRecovery.retryFailed'));
    } finally {
      setRunning(null);
    }
  }, [onUnlocked, t]);

  const runReset = useCallback(async () => {
    setRunning('reset');
    try {
      const result = await resetSavedData();
      if (result.status === 'ready') {
        setDetailsOpen(false);
        showSuccessToast(t('storageRecovery.resetDone'));
      } else {
        showErrorToast(t('storageRecovery.resetFailed'));
      }
    } catch (error) {
      Logger.error('[StorageRecovery] Reset failed', {}, error as Error);
      showErrorToast(t('storageRecovery.resetFailed'));
    } finally {
      setRunning(null);
    }
  }, [t]);

  const confirmReset = useCallback(() => {
    Alert.alert(t('storageRecovery.resetConfirmTitle'), t('storageRecovery.resetConfirmBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('storageRecovery.resetConfirm'),
        style: 'destructive',
        onPress: () => {
          void runReset();
        },
      },
    ]);
  }, [runReset, t]);

  const onRetryPress = useCallback(() => {
    void handleRetry();
  }, [handleRetry]);

  if (health.status !== 'recovery') return null;

  const body =
    health.reason === 'secure-storage-unavailable'
      ? t('storageRecovery.bodyUnavailable')
      : t('storageRecovery.body');

  return (
    <>
      {!dismissed && (
        <View
          style={[
            styles.banner,
            { backgroundColor: theme.colors.warningContainer, paddingTop: insets.top + sp.xs },
          ]}
          accessibilityRole='alert'
        >
          <Icon
            name='lock-closed-outline'
            family='Ionicons'
            size='sm'
            color={theme.colors.onWarningContainer}
          />
          <Text
            variant='body.small'
            weight='medium'
            style={[styles.bannerText, { color: theme.colors.onWarningContainer }]}
            numberOfLines={2}
          >
            {t('storageRecovery.title')}
          </Text>
          <Pressable onPress={openDetails} hitSlop={sp.sm} accessibilityRole='button'>
            <Text
              variant='label.medium'
              weight='semibold'
              style={{ color: theme.colors.onWarningContainer }}
            >
              {t('storageRecovery.details')}
            </Text>
          </Pressable>
          <Pressable
            onPress={dismiss}
            hitSlop={sp.sm}
            accessibilityRole='button'
            accessibilityLabel={t('storageRecovery.a11yDismiss')}
            accessibilityHint={t('common.a11yDismissBannerHint')}
          >
            <Icon
              name='close'
              family='Ionicons'
              size='sm'
              color={theme.colors.onWarningContainer}
            />
          </Pressable>
        </View>
      )}

      <Modal
        visible={detailsOpen}
        transparent
        animationType='fade'
        statusBarTranslucent
        onRequestClose={closeDetails}
      >
        <View style={[styles.overlay, { backgroundColor: theme.colors.overlay.dark }]}>
          <View style={[styles.sheet, { backgroundColor: theme.colors.surface }]}>
            <Text variant='headline.medium' weight='semibold' accessibilityRole='header'>
              {t('storageRecovery.title')}
            </Text>
            <Text variant='body.medium' color='secondary' style={styles.sheetBody}>
              {body}
            </Text>
            <Button
              variant='primary'
              size='lg'
              fullWidth
              loading={running === 'retry'}
              disabled={busy}
              onPress={onRetryPress}
            >
              {t('storageRecovery.retry')}
            </Button>
            <Button
              variant='outline'
              size='lg'
              fullWidth
              loading={running === 'reset'}
              disabled={busy}
              onPress={confirmReset}
            >
              {t('storageRecovery.reset')}
            </Button>
            <Button variant='text' size='lg' fullWidth disabled={busy} onPress={closeDetails}>
              {t('common.close')}
            </Button>
          </View>
        </View>
      </Modal>
    </>
  );
});

StorageRecoveryBanner.displayName = 'StorageRecoveryBanner';

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 1000,
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    paddingHorizontal: sp.md,
    paddingBottom: sp.sm,
  },
  bannerText: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: sp.lg,
  },
  sheet: {
    width: '100%',
    maxWidth: 400,
    alignSelf: 'center',
    borderRadius: radius['2xl'],
    padding: sp.lg,
    gap: sp[3],
  },
  sheetBody: {
    marginBottom: sp.sm,
  },
});
