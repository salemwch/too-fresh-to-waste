/**
 * PrizeThumbnail - the square picture of a prize in the vote sheet.
 *
 * Prize images are links an admin pastes, often a full-size original. A
 * Cloudinary link is asked for at the size shown here (`cloudinarySizedUrl`):
 * a 56 dp thumbnail costs a few kilobytes instead of the whole photo. When the
 * sized image fails (an account with strict transformations refuses URLs it
 * did not approve) the link is loaded as given; when that fails too, or there
 * is no link, the trophy shows.
 */
import React, { memo, useCallback, useMemo, useState } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import FastImage from 'react-native-fast-image';

import { Icon } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { cloudinarySizedUrl } from '@/utils/imageTransform';

const PLACEHOLDER_COLOR = colorTokens.base.neutral[300];
const NO_FAILURES: readonly string[] = Object.freeze([]);

interface PrizeThumbnailProps {
  /** The prize's `imageUrl`; empty when the admin gave none. */
  uri: string;
  /** Width and height, in dp. */
  size: number;
}

interface Failures {
  /** The link these failures belong to: a new link starts over. */
  uri: string;
  failed: readonly string[];
}

function PrizeThumbnailComponent({ uri, size }: PrizeThumbnailProps) {
  const link = uri.trim();
  // The sized URL first, then the link as given; one entry when they match.
  const attempts = useMemo((): readonly string[] => {
    if (!link) return NO_FAILURES;
    const sized = cloudinarySizedUrl(link, PixelRatio.getPixelSizeForLayoutSize(size));
    return sized === link ? [link] : [sized, link];
  }, [link, size]);

  const [failures, setFailures] = useState<Failures>({ uri: link, failed: NO_FAILURES });
  const failed = failures.uri === link ? failures.failed : NO_FAILURES;
  const attempt = attempts.find(candidate => !failed.includes(candidate));

  // Bound to the attempt it was rendered for, so a late or repeated error of an
  // attempt already given up on moves nothing.
  const onError = useCallback(() => {
    if (attempt === undefined) return;
    setFailures(previous => {
      const known = previous.uri === link ? previous.failed : NO_FAILURES;
      return known.includes(attempt) ? previous : { uri: link, failed: [...known, attempt] };
    });
  }, [attempt, link]);

  const box = useMemo(() => [styles.box, { width: size, height: size }], [size]);

  if (attempt === undefined) {
    return (
      <View style={[box, styles.placeholder]} testID='prize-thumbnail-placeholder'>
        <Icon name='trophy-outline' family='Ionicons' size={24} color={PLACEHOLDER_COLOR} />
      </View>
    );
  }

  return (
    <FastImage
      testID='prize-thumbnail-image'
      source={{
        uri: attempt,
        priority: FastImage.priority.normal,
        cache: FastImage.cacheControl.immutable,
      }}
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
