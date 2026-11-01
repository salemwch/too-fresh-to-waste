/**
 * Settings - what a screen reader says for each language pill.
 *
 * The pill shows the language's own name ("Français") and is read as the name
 * in the current language followed by that native name: "Anglais (English)" in
 * French. The appearance suites only ever see the visible native label, so the
 * translated half had no test: rendering `lang.labelKey` instead of
 * `t(lang.labelKey)` would read "settings.languageName.en (English)" aloud.
 */

import { act, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n, { SUPPORTED_LANGUAGES } from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { SettingsScreen } from '../SettingsScreen';

import type { AppLanguage } from '@/i18n';

// The notifications card reads React Query and the store; it has its own suite
// (SettingsScreen.notificationsCard.test.tsx). Here it is loaded and idle.
jest.mock('../../hooks/useNotificationPreferences', () => ({
  useNotificationPreferences: () => ({
    data: { globalPushEnabled: true, globalEmailEnabled: false, channels: {} },
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
  useUpdatePushEnabled: () => ({ mutate: jest.fn(), isPending: false }),
  useMirrorOffersPush: () => jest.fn(),
}));

jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));

jest.mock('react-native-restart', () => ({ restart: jest.fn() }));

// The saved-offer alerts row reads the store and React Query; it has its own suite.
jest.mock('@/features/notifications/components/FavoriteBackSettingRow', () => ({
  FavoriteBackSettingRow: () => null,
}));

type Bundle = typeof fr;

const CODES = Object.keys(SUPPORTED_LANGUAGES) as AppLanguage[];

/**
 * Renders, then lets the notification preferences load settle inside act. It
 * starts from requestIdleCallback, a setTimeout(0) in jest.setup.js, so one
 * timer turn runs it.
 */
const renderSettings = async () => {
  render(
    <ThemeProvider defaultTheme='light'>
      <SettingsScreen {...({} as React.ComponentProps<typeof SettingsScreen>)} />
    </ThemeProvider>,
  );
  await act(async () => {
    await new Promise(resolve => {
      setTimeout(resolve, 0);
    });
  });
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('the language pills in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it.each(CODES)('reads the %s pill by its translated name, then its own name', async code => {
    await renderSettings();

    const label = `${t.settings.languageName[code]} (${SUPPORTED_LANGUAGES[code].nativeLabel})`;
    const pill = screen.getByLabelText(label);

    expect(pill.props['accessibilityRole']).toBe('radio');
  });

  it('marks the current language as the selected pill', async () => {
    await renderSettings();

    const current = screen.getByLabelText(
      `${t.settings.languageName[locale]} (${SUPPORTED_LANGUAGES[locale].nativeLabel})`,
    );

    expect(current.props['accessibilityState']).toEqual({ selected: true });
  });

  it('reads no key path aloud', async () => {
    await renderSettings();

    expect(screen.queryAllByLabelText(/settings\.languageName/u)).toHaveLength(0);
  });
});
