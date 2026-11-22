/**
 * PrizeThumbnail - a prize image an admin linked, at the size it is shown.
 *
 * A Cloudinary link is asked for resized; if that fails (an account with
 * strict transformations answers 401 to any URL it did not approve) the link is
 * loaded as given, and only when that fails too does the trophy show. Other
 * links load as given. No link shows the trophy at once.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { PixelRatio } from 'react-native';

import { PrizeThumbnail } from '../PrizeThumbnail';

jest.mock('@/design-system/components/atoms', () => ({ Icon: () => null }));

const CLOUD = 'https://res.cloudinary.com/tftw/image/upload';
const ORIGINAL = `${CLOUD}/v1712/prizes/tv.jpg`;
const SIZED = `${CLOUD}/c_limit,w_200/f_webp/q_auto/v1712/prizes/tv.jpg`;
const STORAGE = 'https://storage.googleapis.com/bucket/tv.jpg';

const IMAGE = 'prize-thumbnail-image';
const PLACEHOLDER = 'prize-thumbnail-placeholder';

const shownUri = (): string | undefined =>
  (screen.getByTestId(IMAGE).props as { source?: { uri?: string } }).source?.uri;

const fail = () => {
  act(() => {
    fireEvent(screen.getByTestId(IMAGE), 'error');
  });
};

beforeEach(() => {
  // 56 dp on a 3x screen.
  jest.spyOn(PixelRatio, 'getPixelSizeForLayoutSize').mockImplementation(dp => dp * 3);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('PrizeThumbnail', () => {
  it('asks Cloudinary for the image at its shown size in physical pixels', () => {
    render(<PrizeThumbnail uri={ORIGINAL} size={56} />);

    expect(PixelRatio.getPixelSizeForLayoutSize).toHaveBeenCalledWith(56);
    expect(shownUri()).toBe(SIZED);
    expect(screen.queryByTestId(PLACEHOLDER)).toBeNull();
  });

  it('loads the link as given when the sized image fails', () => {
    render(<PrizeThumbnail uri={ORIGINAL} size={56} />);

    fail();

    expect(shownUri()).toBe(ORIGINAL);
    expect(screen.queryByTestId(PLACEHOLDER)).toBeNull();
  });

  it('shows the trophy once the link as given fails too', () => {
    render(<PrizeThumbnail uri={ORIGINAL} size={56} />);

    fail();
    fail();

    expect(screen.queryByTestId(IMAGE)).toBeNull();
    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();
  });

  it('loads any other link as given, and shows the trophy at its first failure', () => {
    render(<PrizeThumbnail uri={STORAGE} size={56} />);

    expect(shownUri()).toBe(STORAGE);
    fail();

    expect(screen.queryByTestId(IMAGE)).toBeNull();
    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();
  });

  it.each([
    ['an empty link', ''],
    ['a link of spaces', '   '],
  ])('shows the trophy for %s', (_label, uri) => {
    render(<PrizeThumbnail uri={uri} size={56} />);

    expect(screen.queryByTestId(IMAGE)).toBeNull();
    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();
  });

  it('starts over with a new link after the old one failed', () => {
    const { rerender } = render(<PrizeThumbnail uri={STORAGE} size={56} />);
    fail();
    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();

    rerender(<PrizeThumbnail uri={ORIGINAL} size={56} />);

    expect(shownUri()).toBe(SIZED);
  });

  it('a repeated failure of the same attempt moves on only once', () => {
    render(<PrizeThumbnail uri={ORIGINAL} size={56} />);
    const image = screen.getByTestId(IMAGE);

    act(() => {
      fireEvent(image, 'error');
      fireEvent(image, 'error');
    });

    // The second error belonged to the sized attempt already given up on.
    expect(shownUri()).toBe(ORIGINAL);
  });
});
