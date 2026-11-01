/**
 * BusyIndicator - DESIGN.md §15.3 background work: nothing inside the first
 * 300 ms, then a small indicator that never blocks a touch.
 */

import { act, render, screen } from '@testing-library/react-native';
import React from 'react';

import en from '@/i18n/locales/en.json';

import { ThemeProvider } from '../../../providers';

import { BusyIndicator } from './BusyIndicator';

const ID = 'busy';

function renderBusy(busy: boolean) {
  return render(
    <ThemeProvider>
      <BusyIndicator busy={busy} testID={ID} />
    </ThemeProvider>,
  );
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('BusyIndicator', () => {
  it('shows nothing for work that ends inside 300 ms', () => {
    const { rerender } = renderBusy(true);
    act(() => jest.advanceTimersByTime(299));
    expect(screen.queryByTestId(ID)).toBeNull();

    rerender(
      <ThemeProvider>
        <BusyIndicator busy={false} testID={ID} />
      </ThemeProvider>,
    );
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.queryByTestId(ID)).toBeNull();
  });

  it('appears at 300 ms, announced and not catching touches, and goes when the work ends', () => {
    const { rerender } = renderBusy(true);
    act(() => jest.advanceTimersByTime(300));

    const indicator = screen.getByTestId(ID);
    expect(indicator).toHaveProp('pointerEvents', 'none');
    expect(indicator).toHaveProp('accessibilityRole', 'progressbar');
    expect(indicator).toHaveProp('accessibilityLabel', en.common.a11yLoading);

    rerender(
      <ThemeProvider>
        <BusyIndicator busy={false} testID={ID} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId(ID)).toBeNull();
  });

  it('shows nothing while idle', () => {
    renderBusy(false);
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.queryByTestId(ID)).toBeNull();
  });
});
