/**
 * What shows while the app works out where to start, instead of a spinner: a
 * copy of the Android launch screen (styles.xml `Theme.App.Starting`), so the
 * handover from the system splash to the app cannot be seen. On Android the
 * launch screen normally covers this whole time; this is what remains on iOS
 * and if the launch screen's cap passes first.
 *
 * The splash draws the adaptive launcher icon with no icon background: the
 * icon at 288 dp, masked to a 192 dp circle (core-splashscreen 1.2.0
 * `splashscreen_icon_size_no_background` and its mask; the platform spec is
 * developer.android.com/develop/ui/views/launch/splash-screen#dimensions).
 * Here the circle is the icon's background layer (`primary[500]`) and the leaf
 * is its foreground layer, copied byte for byte into `launch-mark*.png`
 * (DESIGN.md §19-E49; `LaunchView.splashParity.test.tsx` keeps them equal).
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, View } from 'react-native';

import launchMark from '@/assets/images/launch-mark.png';
import { colorTokens } from '@/design-system/tokens/colors';

/** The splash icon: the adaptive icon's 108 dp canvas drawn at 288 dp. */
export const SPLASH_ICON_SIZE = 288;
/** The part of it the splash shows: a circle 192 dp across. */
export const SPLASH_ICON_VISIBLE = 192;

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
      <View style={styles.disc} testID='launch-view-disc'>
        <Image
          source={launchMark}
          style={styles.mark}
          accessible={false}
          accessibilityIgnoresInvertColors
          testID='launch-view-mark'
        />
      </View>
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
  disc: {
    width: SPLASH_ICON_VISIBLE,
    height: SPLASH_ICON_VISIBLE,
    borderRadius: SPLASH_ICON_VISIBLE / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colorTokens.base.primary[500],
  },
  mark: {
    width: SPLASH_ICON_SIZE,
    height: SPLASH_ICON_SIZE,
  },
});
