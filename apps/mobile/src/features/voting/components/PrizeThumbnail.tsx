/**
 * PrizeThumbnail - the square picture of a prize in the vote sheet.
 *
 * Prize pictures are uploaded by the admin to our storage, already resized to
 * a thumbnail as WebP (`IMAGE_PRESETS.prize` on the server), so the stored URL
 * is loaded as is. When it fails to load, or there is none, the trophy shows.
 */
import React, { memo, useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import FastImage from 'react-native-fast-image';

import { Icon } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

const PLACEHOLDER_COLOR = colorTokens.base.neutral[300];

interface PrizeThumbnailProps {
  /** The prize's `imageUrl`; empty when the admin gave none. */
  uri: string;
  /** Width and height, in dp. */
  size: number;
}

function PrizeThumbnailComponent({ uri, size }: PrizeThumbnailProps) {
  const link = uri.trim();
  // The link that failed to load: a new link starts over.
  const [failedLink, setFailedLink] = useState<string | null>(null);
  const onError = useCallback(() => setFailedLink(link), [link]);

  const box = useMemo(() => [styles.box, { width: size, height: size }], [size]);
  const source = useMemo(
    () => ({
      uri: link,
      priority: FastImage.priority.normal,
      cache: FastImage.cacheControl.immutable,
    }),
    [link],
  );

  if (!link || failedLink === link) {
    return (
      <View style={[box, styles.placeholder]} testID='prize-thumbnail-placeholder'>
        <Icon name='trophy-outline' family='Ionicons' size={24} color={PLACEHOLDER_COLOR} />
      </View>
    );
  }

  return (
    <FastImage
      testID='prize-thumbnail-image'
      source={source}
      style={box}
      resizeMode={FastImage.resizeMode.cover}
      onError={onError}
      accessibilityIgnoresInvertColors
    />
  );
}

export const PrizeThumbnail = memo(PrizeThumbnailComponent);

const styles = StyleSheet.create({
  box: {
    borderRadius: 8,
    backgroundColor: PLACEHOLDER_COLOR,
  },
  placeholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
});
