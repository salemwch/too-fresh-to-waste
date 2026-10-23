/**
 * The network banner, in every language, for every cause the bus can carry.
 *
 * ErrorHandler emits a translation key (networkBannerKeyFor), never text, and
 * RootNavigator translates it at render. A key that is missing from a locale,
 * or text translated once at emit time, would show English or a key path in
 * the banner; both fail here.
 */
import { networkBannerMessage } from '../networkBannerMessage';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { networkBannerKeyFor } from '@/utils/errorHandler';

import type { Translate } from '@/i18n/translate';

const LOCALES = { en, fr, ar } as const;

const translateIn =
  (lng: string): Translate =>
  (key, options) =>
    i18n.t(key, { ...options, lng });

/** Each cause ErrorHandler tells apart, and the copy it must end up as. */
const CAUSES = [
  ['a timeout', 'ECONNABORTED', (b: typeof en) => b.errors.categorized.timeout],
  ['a refused connection', 'ECONNREFUSED', (b: typeof en) => b.errors.categorized.unreachable],
  ['no network', 'ERR_NETWORK', (b: typeof en) => b.errors.byType.network.message],
] as const;

describe.each(Object.entries(LOCALES))('in %s', (locale, bundle) => {
  const t = translateIn(locale);

  it.each(CAUSES)('names %s in the language', (_cause, code, copy) => {
    const key = networkBannerKeyFor({ code });

    expect(networkBannerMessage(false, key, t)).toBe(copy(bundle as typeof en));
  });

  it('says the device is offline, whatever request failed with it', () => {
    const key = networkBannerKeyFor({ code: 'ECONNABORTED' });

    expect(networkBannerMessage(true, key, t)).toBe(bundle.common.noInternetConnection);
    expect(networkBannerMessage(true, null, t)).toBe(bundle.common.noInternetConnection);
  });

  it('says nothing when online and nothing failed', () => {
    expect(networkBannerMessage(false, null, t)).toBe('');
  });
});

it('gives each cause its own copy in each language, so the checks cannot pass on one string', () => {
  for (const bundle of Object.values(LOCALES)) {
    const texts = CAUSES.map(([, , copy]) => copy(bundle as typeof en));
    expect(new Set(texts).size).toBe(CAUSES.length);
  }
  const timeouts = Object.values(LOCALES).map(b => (b as typeof en).errors.categorized.timeout);
  expect(new Set(timeouts).size).toBe(3);
});

it('follows a language switch made while the banner shows', async () => {
  const key = networkBannerKeyFor({ code: 'ECONNREFUSED' });
  const live: Translate = (k, options) => i18n.t(k, options);
  try {
    await i18n.changeLanguage('fr');
    const before = networkBannerMessage(false, key, live);
    await i18n.changeLanguage('ar');

    expect(before).toBe(fr.errors.categorized.unreachable);
    expect(networkBannerMessage(false, key, live)).toBe(ar.errors.categorized.unreachable);
  } finally {
    await i18n.changeLanguage('en');
  }
});
