/**
 * An email link's language (`?lang=`) and the app's: the link is used only
 * when the user picked no language in Settings and no restart is needed.
 */
import { LINK_LANGUAGE_PARAM } from '@foodwaste/shared';

import i18next, { setStoredLanguage, type AppLanguage } from '@/i18n';
import { resetAppDirectionForTests, setAppDirection } from '@/i18n/direction';
import {
  applyLinkLanguage,
  decideLinkLanguage,
  linkLanguageOf,
  type LinkLanguageDecision,
} from '@/i18n/linkLanguage';
import { linkingConfig } from '@/navigation/linking';
import { mmkvStorage } from '@/storage/mmkv';

const LANGUAGES: readonly AppLanguage[] = ['en', 'fr', 'ar'];
const STORED_LANGUAGE_KEY = 'app-language';

describe('linkLanguageOf: the language a link names', () => {
  it.each<[string, AppLanguage | undefined]>([
    ['verify-email?token=t1&lang=fr', 'fr'],
    ['reset-password?lang=ar&token=t1', 'ar'],
    ['https://toofreshtowaste.com/login?lang=en', 'en'],
    // As the web middleware reads it: the first supported one wins.
    ['verify-email?lang=zz&token=t1&lang=fr', 'fr'],
    ['verify-email?lang=fr&lang=ar', 'fr'],
    ['verify-email?lang=&lang=ar', 'ar'],
    // None, or none supported.
    ['verify-email', undefined],
    ['verify-email?token=t1', undefined],
    ['verify-email?token=t1&lang=zz', undefined],
    ['verify-email?token=t1&lang=FR', undefined],
    ['verify-email?token=t1&lang', undefined],
    ['verify-email?xlang=fr&langs=ar', undefined],
    // Not decoded: an escaped value is not a language, and cannot throw.
    ['verify-email?lang=%61r', undefined],
    ['verify-email?lang=%E0%A4%A', undefined],
    // Object keys are not languages.
    ['verify-email?lang=constructor', undefined],
    ['verify-email?lang=__proto__', undefined],
    // A fragment is not the query.
    ['verify-email?token=t1#lang=fr', undefined],
    ['verify-email#x?lang=fr', undefined],
  ])('%s → %s', (link, expected) => {
    expect(linkLanguageOf(link)).toBe(expected);
  });

  it('reads the shared parameter name, the one the backend writes', () => {
    expect(linkLanguageOf(`login?${LINK_LANGUAGE_PARAM}=fr`)).toBe('fr');
  });
});

describe('decideLinkLanguage: every input', () => {
  const linked: ReadonlyArray<AppLanguage | undefined> = [undefined, ...LANGUAGES];
  const cases = linked.flatMap(link =>
    LANGUAGES.flatMap(current =>
      [false, true].flatMap(chosen =>
        [false, true].map(rtl => [link, current, chosen, rtl] as const),
      ),
    ),
  );

  it.each(cases)('link %s, app %s, picked in Settings %s, RTL %s', (link, current, chosen, rtl) => {
    const decision = decideLinkLanguage(link, current, chosen, rtl);
    let expected: LinkLanguageDecision;
    if (link === undefined) expected = { action: 'keep', reason: 'none' };
    else if (link === current) expected = { action: 'keep', reason: 'same' };
    else if (chosen) expected = { action: 'keep', reason: 'chosen' };
    else if ((link === 'ar') !== rtl) expected = { action: 'keep', reason: 'direction' };
    else expected = { action: 'use', language: link };
    expect(decision).toEqual(expected);
  });

  it('never overrides a language picked in Settings', () => {
    for (const [link, current, , rtl] of cases) {
      expect(decideLinkLanguage(link, current, true, rtl).action).toBe('keep');
    }
  });

  it('never asks for a restart: a link to or from Arabic keeps the app as it is', () => {
    expect(decideLinkLanguage('ar', 'en', false, false)).toEqual({
      action: 'keep',
      reason: 'direction',
    });
    expect(decideLinkLanguage('fr', 'ar', false, true)).toEqual({
      action: 'keep',
      reason: 'direction',
    });
  });
});

describe('applyLinkLanguage, through the links the app opens', () => {
  beforeEach(async () => {
    mmkvStorage.remove(STORED_LANGUAGE_KEY);
    setAppDirection('ltr');
    await i18next.changeLanguage('en');
  });

  afterAll(async () => {
    mmkvStorage.remove(STORED_LANGUAGE_KEY);
    resetAppDirectionForTests();
    await i18next.changeLanguage('en');
  });

  // The cast linking.test.ts explains: under exactOptionalPropertyTypes the
  // options type is narrower than LinkingOptions['config'], the same object at
  // runtime (React Navigation hands this one in production).
  type PathOptions = Parameters<NonNullable<typeof linkingConfig.getStateFromPath>>[1];

  function open(path: string) {
    const toState = linkingConfig.getStateFromPath;
    if (toState === undefined) throw new Error('linkingConfig has no getStateFromPath');
    return toState(path, linkingConfig.config as unknown as PathOptions);
  }

  it('the app follows the device: a French verify-email link opens in French, the token kept', () => {
    const state = open('verify-email?token=t1&lang=fr');

    expect(i18next.language).toBe('fr');
    expect(JSON.stringify(state)).toContain('"name":"VerifyEmail"');
    expect(JSON.stringify(state)).toContain('"token":"t1"');
    // Not stored: the next launch follows the device again.
    expect(mmkvStorage.getString(STORED_LANGUAGE_KEY)).toBeUndefined();
  });

  it.each(['reset-password?token=t1&lang=fr', 'login?lang=fr'])('%s opens in French too', path => {
    open(path);
    expect(i18next.language).toBe('fr');
  });

  it('a language picked in Settings stays', () => {
    setStoredLanguage('en');

    open('verify-email?token=t1&lang=fr');

    expect(i18next.language).toBe('en');
  });

  it('an Arabic link to an app in English stays in English: no restart in the middle of the flow', () => {
    const decision = applyLinkLanguage('reset-password?token=t1&lang=ar');

    expect(decision).toEqual({ action: 'keep', reason: 'direction' });
    expect(i18next.language).toBe('en');
  });

  it('a link with no language changes nothing', () => {
    open('verify-email?token=t1');
    expect(i18next.language).toBe('en');
  });
});
