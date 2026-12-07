/**
 * FollowShopButton - what the control says and announces, in en / fr / ar,
 * and that it mirrors in Arabic. Its write rules are useFollowShop.test's; the
 * two places it sits have their own suites (the map's shop sheet, the offer
 * screen).
 *
 * Real from the button down to the HTTP call (fake favourites routes); the
 * queue, network flag, consent signal, navigation and toasts are mocked.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { ActivityIndicator, StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import {
  fakeFavoritesServer,
  holdNextToggle,
  resetFavoritesServer,
} from '@/test-utils/fakeFavoritesApi';

jest.mock(
  '@/services/apiClient',
  () =>
    jest.requireActual<typeof import('@/test-utils/fakeFavoritesApi')>(
      '@/test-utils/fakeFavoritesApi',
    ).apiClientModule,
);
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: {
    enqueue: jest.fn(() => 'queued'),
    mustQueue: () => false,
    flush: jest.fn(() => Promise.resolve()),
    pending: () => [],
  },
}));
jest.mock('@/utils/offlineManager', () => ({ offlineManager: { isOffline: () => false } }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/features/notifications/services/favoriteBackPrompt', () => ({
  favoriteBackPrompt: { request: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isAuthenticated: true, sessionExpiresAt: null, isRecoveringSession: false } }),
}));

import { FollowShopButton } from '../FollowShopButton';

const SHOP = '650000000000000000000abc';
const NAME = 'Boulangerie Messadine';

let client: QueryClient;

function renderButton(named = true) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <FollowShopButton shopId={SHOP} {...(named ? { shopName: NAME } : {})} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

const button = () => screen.getByTestId('follow-shop');

/** Physical sides that do not mirror in Arabic (DESIGN.md §10.1). */
const PHYSICAL = [
  'left',
  'right',
  'marginLeft',
  'marginRight',
  'paddingLeft',
  'paddingRight',
  'borderLeftWidth',
  'borderRightWidth',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomLeftRadius',
  'borderBottomRightRadius',
] as const;

function physicalStylesUnder(node: ReturnType<typeof button>): string[] {
  const found: string[] = [];
  const walk = (n: typeof node): void => {
    const flat = (StyleSheet.flatten(n.props['style'] as never) ?? {}) as Record<string, unknown>;
    for (const key of PHYSICAL) if (key in flat) found.push(`${String(n.type)}.${key}`);
    for (const child of n.children) if (typeof child !== 'string') walk(child);
  };
  walk(node);
  return found;
}

beforeEach(() => {
  resetFavoritesServer();
});

afterEach(async () => {
  client.clear();
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

describe.each([
  ['en', en.favorites.followShop],
  ['fr', fr.favorites.followShop],
  ['ar', ar.favorites.followShop],
] as const)('in %s', (language, copy) => {
  beforeEach(async () => {
    await act(async () => {
      await i18n.changeLanguage(language);
    });
  });

  it('says "Follow shop", names the shop to a screen reader, and is not selected', async () => {
    renderButton();
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));

    expect(screen.getByText(copy.follow)).toBeTruthy();
    expect(button()).toHaveProp('accessibilityRole', 'button');
    expect(button()).toHaveProp('accessibilityLabel', copy.a11yFollow.replace('{{name}}', NAME));
    expect(button()).toHaveProp('accessibilityState', expect.objectContaining({ selected: false }));
  });

  it('says "Following" and is selected for a followed shop', async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    renderButton();

    expect(await screen.findByText(copy.following)).toBeTruthy();
    expect(button()).toHaveProp('accessibilityLabel', copy.a11yFollowing.replace('{{name}}', NAME));
    expect(button()).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));
  });

  it('without a shop name, announces its visible label', async () => {
    renderButton(false);
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));

    expect(button()).toHaveProp('accessibilityLabel', copy.follow);
  });
});

describe('the tap', () => {
  it('flips to "Following" at once, with no spinner, and is disabled until saved', async () => {
    renderButton();
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));
    const release = holdNextToggle();

    fireEvent.press(button());

    expect(await screen.findByText(en.favorites.followShop.following)).toBeTruthy();
    expect(button()).toHaveProp('accessibilityState', expect.objectContaining({ disabled: true }));
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);

    release();
    await waitFor(() =>
      expect(button()).toHaveProp(
        'accessibilityState',
        expect.objectContaining({ disabled: false, selected: true }),
      ),
    );
  });
});

describe('in Arabic', () => {
  it('uses no physical side, so it mirrors', async () => {
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    renderButton();
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));

    expect(physicalStylesUnder(button())).toEqual([]);
  });
});
