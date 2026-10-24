/**
 * The toast helpers and the one `<Toast>` root against DESIGN.md §13.10:
 * bottom-centre, success gone at 4 s, errors stay until closed and carry a
 * close button.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';
import Toast from 'react-native-toast-message';

import i18n from '@/i18n';

import { ToastHost, showErrorToast, showInfoToast, showSuccessToast, toastConfig } from '../toast';
import { toastBottomOffset } from '../toastPlacement';

jest.mock('react-native-toast-message', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const MockToast = jest.fn((props: Record<string, unknown>) => (
    <View testID='toast-root' {...props} />
  )) as jest.Mock & { show: jest.Mock; hide: jest.Mock };
  MockToast.show = jest.fn();
  MockToast.hide = jest.fn();
  return { __esModule: true, default: MockToast };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

const mockShow = Toast.show as jest.Mock;
const mockHide = Toast.hide as jest.Mock;
const lastShown = (): Record<string, unknown> =>
  mockShow.mock.calls[mockShow.mock.calls.length - 1]?.[0] as Record<string, unknown>;

beforeEach(() => {
  mockShow.mockClear();
  mockHide.mockClear();
});

describe('toast helpers', () => {
  it('an error toast stays until it is closed', () => {
    showErrorToast('Payment failed');
    expect(lastShown()).toMatchObject({ type: 'error', autoHide: false });
    expect(lastShown()).not.toHaveProperty('visibilityTime');
  });

  it('a success toast hides after 4 s', () => {
    showSuccessToast('Saved');
    expect(lastShown()).toMatchObject({ type: 'success', visibilityTime: 4000 });
  });

  it.each([
    ['error', () => showErrorToast('a')],
    ['success', () => showSuccessToast('a')],
    ['info', () => showInfoToast('a')],
  ])('a %s toast leaves its placement to the root', (_type, show) => {
    show();
    for (const key of ['position', 'topOffset', 'bottomOffset']) {
      expect(lastShown()).not.toHaveProperty(key);
    }
  });
});

describe('ToastHost', () => {
  const rootProps = (): Record<string, unknown> =>
    (Toast as unknown as jest.Mock).mock.calls.at(-1)?.[0] as Record<string, unknown>;

  it('puts every toast at the bottom, clear of the tab bar', () => {
    render(<ToastHost />);
    expect(rootProps()).toMatchObject({
      position: 'bottom',
      bottomOffset: toastBottomOffset(34, 0),
    });
  });

  it('moves above the keyboard on Android', () => {
    const listeners: Partial<Record<string, (e: KeyboardEvent) => unknown>> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation((event, cb) => {
      listeners[event] = cb;
      return { remove: jest.fn() } as never;
    });
    const os = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    try {
      render(<ToastHost />);
      const { act } = jest.requireActual<typeof import('@testing-library/react-native')>(
        '@testing-library/react-native',
      );
      act(() => {
        listeners['keyboardDidShow']?.({ endCoordinates: { height: 300 } } as KeyboardEvent);
      });
      expect(rootProps()).toMatchObject({ bottomOffset: toastBottomOffset(34, 300) });
      act(() => {
        listeners['keyboardDidHide']?.({} as KeyboardEvent);
      });
      expect(rootProps()).toMatchObject({ bottomOffset: toastBottomOffset(34, 0) });
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
      spy.mockRestore();
    }
  });
});

type Renderer = (props: never) => React.ReactElement;
const renderer = (kind: 'error' | 'info'): Renderer => toastConfig[kind] as Renderer;
const liveRegion = (): unknown =>
  (screen.getByTestId('toast-card').props as Record<string, unknown>)['accessibilityLiveRegion'];

describe('the error toast', () => {
  it.each(['en', 'fr', 'ar'])('carries a close button that closes it (%s)', async locale => {
    await i18n.changeLanguage(locale);
    render(renderer('error')({ text1: 'x', text2: 'y', onPress: jest.fn() } as never));
    const close = screen.getByLabelText(i18n.t('common.close'));
    expect(close.props['accessibilityHint']).toBe(i18n.t('common.a11yCloseToastHint'));
    fireEvent.press(close);
    expect(mockHide).toHaveBeenCalledTimes(1);
  });

  it('is announced assertively, the others politely', () => {
    const { unmount } = render(renderer('error')({ text1: 'x', onPress: jest.fn() } as never));
    expect(liveRegion()).toBe('assertive');
    unmount();
    render(renderer('info')({ text1: 'x', onPress: jest.fn() } as never));
    expect(liveRegion()).toBe('polite');
    expect(screen.queryByLabelText(i18n.t('common.close'))).toBeNull();
  });
});
