import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type {
  EngineCopy,
  EngineSettingsVersion,
  EngineStatRow,
  EngineStats,
} from '@/types/notification-engine';

/**
 * Shared fixtures of the notification engine admin tests (Rules, History,
 * Performance): one settings version, one wording, stats builders, and a
 * render in any locale with a fresh query cache.
 */

const ENGINE_MESSAGES = { en, fr, ar } as const;
export type EngineTestLocale = keyof typeof ENGINE_MESSAGES;
export const ENGINE_LOCALES = ['en', 'fr', 'ar'] as const;

export const engineMessages = (locale: EngineTestLocale) =>
  ENGINE_MESSAGES[locale].adminNotifications.engine;

/** The app-wide strings the engine admin also shows: the close button, the unsaved-changes question. */
export const commonMessages = (locale: EngineTestLocale) => ENGINE_MESSAGES[locale].common;

/** A 2xx answer in the backend envelope, as the service returns it. */
export const ok = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } }) as never;

/** A refused request as axios rejects it. */
export const refusal = (status: number, body: Record<string, unknown>) => ({
  response: { status, data: { status, ...body } },
});

export const ENGINE_SETTINGS: EngineSettingsVersion = {
  version: 4,
  settings: {
    types: { favorite_back: { enabled: true }, price_reduced: { enabled: true } },
    quietHours: { start: '22:00', end: '08:00' },
    maxPromotionalPerDay: 3,
    peoplePerBag: 3,
    waveIntervalMinutes: 10,
    maxWaves: 3,
    settleMinutes: 2,
    minMinutesBeforePickupEnds: 30,
    scarcityMaxLeft: 5,
  },
  createdBy: 'a1',
  reason: 'r',
  createdAt: '2026-10-31T17:02:00.000Z',
  restoredFrom: null,
};

export const ENGINE_COPY: EngineCopy = {
  version: 4,
  defaults: {},
  override: {},
  slots: [],
  limits: { title: 50, body: 120, lead: 60 },
};

type StatCounts = EngineStatRow['counts'];

export const statCounts = (sent: number, extra: Partial<StatCounts> = {}): StatCounts => ({
  sent,
  opened: 0,
  attributedAfterOpen: 0,
  attributedWithoutOpen: 0,
  purchasedAfterOpen: 0,
  purchasedWithoutOpen: 0,
  purchaseReversed: 0,
  optOutConsentRevoked: 0,
  optOutPushDisabled: 0,
  osPermissionRevoked: 0,
  favoriteRemoved: 0,
  skipped: {},
  failed: {},
  unknown: {},
  ...extra,
});

export const statRates = (extra: Partial<EngineStatRow['rates']> = {}): EngineStatRow['rates'] => ({
  open: 0,
  attributed: 0,
  purchase: 0,
  optOut: 0,
  optOutConsentRevoked: 0,
  optOutPushDisabled: 0,
  osPermissionRevoked: 0,
  favoriteRemoved: 0,
  ...extra,
});

export const statRow = (
  day: string,
  counts: StatCounts,
  locale: EngineStatRow['locale'] = 'fr',
): EngineStatRow => ({
  day,
  messageType: 'favorite_back',
  copyVersion: 4,
  locale,
  counts,
  rates: statRates(),
});

export const engineStats = (
  total: { counts: StatCounts; rates: EngineStatRow['rates'] },
  rows: EngineStatRow[],
): EngineStats => ({ from: '2026-10-04', to: '2026-11-02', total, rows });

export function renderEngine(locale: EngineTestLocale, ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={ENGINE_MESSAGES[locale]}
        timeZone='Africa/Tunis'
      >
        {node}
        <Toaster />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const result = render(wrap(ui));
  return { ...result, client, rerender: (next: ReactNode) => result.rerender(wrap(next)) };
}

/** Lets a mutation or query that a click started reach the service, so "not called" means never. */
export const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));

/** A promise the test resolves or rejects when it chooses: a request in flight. */
export function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
