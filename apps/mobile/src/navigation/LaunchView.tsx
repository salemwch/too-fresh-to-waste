/**
 * What shows while the app works out where to start, instead of a spinner:
 * the brand mark on the app background, the same ground as the Android launch
 * screen (styles.xml `Theme.App.Starting`). On Android the launch screen
 * normally covers this whole time; this is what remains on iOS and if the
 * launch screen's cap passes first.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

// The green mark: `leaf-logo.svg` is the white one, for dark grounds (onboarding).
import GreenLogo from '@/assets/images/green-logo.svg';
import { colorTokens } from '@/design-system/tokens/colors';

/** DESIGN.md §5.2 `3xl` (48px), the largest icon size in the fixed set. */
const MARK_SIZE = 48;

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
    >
      <GreenLogo width={MARK_SIZE} height={MARK_SIZE} accessible={false} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colorTokens.light.background,
  },
});
