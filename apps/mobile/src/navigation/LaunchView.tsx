/**
 * What shows while the app works out where to start, instead of a spinner: a
 * copy of the Android launch screen (styles.xml `Theme.App.Starting`), the
 * app background and nothing on it, so the hand-over from the system splash
 * to the app cannot be seen. On Android the launch screen normally covers this
 * whole time; this is what remains on iOS and if the launch screen's cap
 * passes first.
 *
 * Nothing on it by the owner's decision (2026-11-02, DESIGN.md §19-E50): no
 * logo, no intro. The app opens straight on its first screen: onboarding on a
 * first launch, then Home (or Login when signed out).
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { colorTokens } from '@/design-system/tokens/colors';

export const LaunchView: React.FC = () => {
  const { t } = useTranslation();
  return (
    <View
      style={styles.container}
      testID='launch-view'
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel={t('common.a11yLoading')}
      accessibilityHint={t('common.a11yLoadingHint')}
    />
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colorTokens.light.background,
  },
});
