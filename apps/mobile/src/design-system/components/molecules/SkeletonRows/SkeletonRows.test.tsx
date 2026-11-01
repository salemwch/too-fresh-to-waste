/**
 * SkeletonRows - holds a list's place from the first frame, unseen and silent
 * for 300 ms, then visible and announced (DESIGN.md §15.3).
 */

import { act, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '../../../providers';

import { SkeletonRows } from './SkeletonRows';

const ID = 'rows';
const HIDDEN = { includeHiddenElements: true } as const;

function renderRows(props: Partial<React.ComponentProps<typeof SkeletonRows>> = {}) {
  return render(
    <ThemeProvider>
      <SkeletonRows rows={3} label='Loading places' testID={ID} {...props} />
    </ThemeProvider>,
  );
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('SkeletonRows', () => {
  it('holds its place unseen and silent for the first 300 ms, then shows', () => {
    renderRows();

    const root = screen.getByTestId(ID, HIDDEN);
    expect(root).toHaveStyle({ opacity: 0 });
    expect(root).toHaveProp('accessibilityElementsHidden', true);
    expect(screen.queryByTestId(ID)).toBeNull();

    act(() => jest.advanceTimersByTime(300));

    expect(screen.getByTestId(ID)).not.toHaveStyle({ opacity: 0 });
    expect(screen.getByTestId(ID)).toHaveProp('accessibilityElementsHidden', false);
  });

  it('is one progressbar named by its label', () => {
    renderRows();
    act(() => jest.advanceTimersByTime(300));
    expect(screen.getByRole('progressbar', { name: 'Loading places' })).toBeTruthy();
  });

  it.each([1, 3, 5])('draws %i rows', rows => {
    renderRows({ rows });
    expect(screen.getByTestId(ID, HIDDEN).children).toHaveLength(rows);
  });

  it('draws the leading tile at the size it is given, and none without one', () => {
    renderRows({ rows: 1, leading: { size: 36, borderRadius: 10 } });
    const withLeading = JSON.stringify(screen.toJSON());
    expect(withLeading).toContain('"width":36');
    expect(withLeading).toContain('"borderRadius":10');

    screen.unmount();
    renderRows({ rows: 1 });
    expect(JSON.stringify(screen.toJSON())).not.toContain('"width":36');
  });
});
