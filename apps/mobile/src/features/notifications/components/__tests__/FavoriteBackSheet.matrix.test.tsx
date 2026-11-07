/**
 * Style matrix for the first-save consent sheet (owner pick: concept B): the
 * question with and without the "Next, your phone will ask" line, the pending
 * state, the blocked face and the Offers-channel face. Not a screenshot: see
 * test-utils/visualMatrix.
 */

import React from 'react';

import { matrixSnapshot, type MatrixCase } from '@/test-utils/visualMatrix';

import { FavoriteBackSheet, type FavoriteBackSheetProps } from '../FavoriteBackSheet';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@/utils/toast', () => ({ ToastHost: () => null }));

const CASES: MatrixCase[] = [
  { device: 'standard', theme: 'light', locale: 'en' },
  { device: 'standard', theme: 'dark', locale: 'en' },
  { device: 'standard', theme: 'light', locale: 'ar' },
  { device: 'small', theme: 'light', locale: 'fr' },
];

const noop = () => undefined;
const sheet = (props: Partial<FavoriteBackSheetProps>) => (
  <FavoriteBackSheet
    visible
    face='ask'
    canAsk
    pending={false}
    onYes={noop}
    onNotNow={noop}
    onDismiss={noop}
    onOpenSettings={noop}
    onDone={noop}
    {...props}
  />
);

describe('FavoriteBackSheet', () => {
  matrixSnapshot('ask, Android will ask next', sheet({}), CASES);
  matrixSnapshot('ask, phone already decided', sheet({ canAsk: false }), CASES);
  matrixSnapshot("ask, the phone's steps after yes run", sheet({ pending: true }), CASES);
  matrixSnapshot('blocked', sheet({ face: 'blocked' }), CASES);
  matrixSnapshot('Offers channel off', sheet({ face: 'channelOff' }), CASES);
});
