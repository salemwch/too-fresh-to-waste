/**
 * SpotLockedInModal - the one-time "Spot locked in" sheet. When it opens is
 * the screen's decision (`shouldShowLockedIn`, tested with the utils); the
 * sheet's own job is the copy for the season's winner count and closing.
 */
import { fireEvent, render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import en from '@/i18n/locales/en.json';

import { SpotLockedInModal } from '../SpotLockedInModal';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const L = en.leaderboard;

const renderSheet = (recipientCount: number, onClose = jest.fn()) =>
  render(<SpotLockedInModal visible onClose={onClose} recipientCount={recipientCount} />);

describe('SpotLockedInModal', () => {
  it('names the top N the player must stay in', () => {
    const { getByText } = renderSheet(3);

    expect(getByText(L.lockedInSheetTitle)).toBeTruthy();
    expect(getByText(L.lockedInSheetBody_other.replace('{{count}}', '3'))).toBeTruthy();
  });

  it('says "stay first" when one player wins', () => {
    expect(renderSheet(1).getByText(L.lockedInSheetBody_one)).toBeTruthy();
  });

  it('closes from its button', () => {
    const onClose = jest.fn();
    const { getByText } = renderSheet(3, onClose);

    fireEvent.press(getByText(L.lockedInSheetCta));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on a tap on the sheet itself', () => {
    const onClose = jest.fn();
    const { getByTestId } = renderSheet(3, onClose);

    fireEvent.press(getByTestId('spot-locked-in-sheet'));

    expect(onClose).not.toHaveBeenCalled();
  });
});
