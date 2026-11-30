/**
 * PrizeThumbnail - a prize picture from our storage, loaded as stored.
 *
 * The server resizes prize pictures at upload, so the link is never rewritten.
 * When it fails to load the trophy shows; no link shows the trophy at once; a
 * new link starts over.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { PrizeThumbnail } from '../PrizeThumbnail';

jest.mock('@/design-system/components/atoms', () => ({ Icon: () => null }));

const STORAGE = 'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes';
const TV = `${STORAGE}/tv_1767945302733_b1cac63c.webp`;
const SCOOTER = `${STORAGE}/scooter_1767945302733_d4e5f6a7.webp`;

const IMAGE = 'prize-thumbnail-image';
const PLACEHOLDER = 'prize-thumbnail-placeholder';

const shownUri = (): string | undefined =>
  (screen.getByTestId(IMAGE).props as { source?: { uri?: string } }).source?.uri;

const fail = () => {
  act(() => {
    fireEvent(screen.getByTestId(IMAGE), 'error');
  });
};

describe('PrizeThumbnail', () => {
  it('loads the stored link exactly as given', () => {
    render(<PrizeThumbnail uri={TV} size={56} />);

    expect(shownUri()).toBe(TV);
    expect(screen.queryByTestId(PLACEHOLDER)).toBeNull();
  });

  it('loads the link without the spaces around it', () => {
    render(<PrizeThumbnail uri={`  ${TV} `} size={56} />);

    expect(shownUri()).toBe(TV);
  });

  it('shows the trophy once the link fails to load', () => {
    render(<PrizeThumbnail uri={TV} size={56} />);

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
    const { rerender } = render(<PrizeThumbnail uri={TV} size={56} />);
    fail();
    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();

    rerender(<PrizeThumbnail uri={SCOOTER} size={56} />);

    expect(shownUri()).toBe(SCOOTER);
  });

  it('a repeated failure of the same link still shows the trophy', () => {
    render(<PrizeThumbnail uri={TV} size={56} />);
    const image = screen.getByTestId(IMAGE);

    act(() => {
      fireEvent(image, 'error');
      fireEvent(image, 'error');
    });

    expect(screen.getByTestId(PLACEHOLDER)).toBeTruthy();
  });

  it('is the size it is given', () => {
    render(<PrizeThumbnail uri={TV} size={56} />);

    const style = (screen.getByTestId(IMAGE).props as { style: unknown[] }).style;
    expect(style).toContainEqual({ width: 56, height: 56 });
  });
});
