/**
 * UserAvatar — profile image with an initials fallback.
 *
 * Used by both the podium and the list rows at four different sizes, so the
 * frame is computed from `size` rather than fixed in the StyleSheet.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import FastImage from 'react-native-fast-image';

import { Text } from '@/design-system/components/atoms';

import { IMAGE_PRESETS, getOptimizedImageUrl } from '@/utils/imageTransform';

import { CHAMPION_GOLD, GOLD_10 } from '../../constants/palette';

const styles = StyleSheet.create({
  fallback: {
    backgroundColor: GOLD_10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  initials: {
    color: CHAMPION_GOLD,
  },
});

/**
 * Initials take a role by frame size, about a third of the frame each: the
 * podium champion (88) `stat` (28), the runners-up (64) `title.large` (20),
 * a list row (36) `label.large` (14). All bold.
 */
const initialsVariant = (size: number): 'stat' | 'title.large' | 'label.large' =>
  size >= 80 ? 'stat' : size >= 56 ? 'title.large' : 'label.large';

const RING_WIDTH = 2.5;

export interface UserAvatarProps {
  uri: string | null;
  firstName: string;
  lastName: string;
  size: number;
  /** Adds a ring — the podium uses it to mark champion and medal places. */
  borderColor?: string;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  uri,
  firstName,
  lastName,
  size,
  borderColor,
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const handleError = useCallback(() => setImageFailed(true), []);

  const frameStyle = useMemo(() => ({ width: size, height: size, borderRadius: size / 2 }), [size]);
  const ringStyle = useMemo(
    () => (borderColor != null ? { borderWidth: RING_WIDTH, borderColor } : undefined),
    [borderColor],
  );
  const initials = `${firstName?.[0] ?? '?'}${lastName?.[0] ?? ''}`.toUpperCase();

  if (uri != null && !imageFailed) {
    const optimizedUri = getOptimizedImageUrl(uri, IMAGE_PRESETS.avatar) ?? uri;
    return (
      <FastImage
        source={{ uri: optimizedUri, priority: FastImage.priority.normal }}
        style={[frameStyle, ringStyle]}
        onError={handleError}
      />
    );
  }

  return (
    <View style={[styles.fallback, frameStyle, ringStyle]}>
      <Text variant={initialsVariant(size)} weight='bold' style={styles.initials}>
        {initials}
      </Text>
    </View>
  );
};
