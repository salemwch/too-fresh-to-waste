/**
 * The language an email link names (`?lang=`, LINK_LANGUAGE_PARAM: the
 * backend writes the account's language on /verify-email, /reset-password and
 * /login), and what the app does with it.
 *
 * The app's language belongs to the user, so a link never overrides it. It is
 * used only where it changes nothing the user decided and interrupts nothing:
 * - a language picked in Settings stays: the user's choice wins over a link;
 * - a change of text direction (to or from Arabic) is skipped: it needs the
 *   app to restart (SettingsScreen), which would break the flow the link
 *   opened (a reset form, a verification);
 * - otherwise the app, which was only guessing from the device, shows the
 *   language the email was written in, for this session. It is not stored:
 *   the next launch follows the device again, and Settings still decides.
 */
import { LINK_LANGUAGE_PARAM } from '@foodwaste/shared';

import { isAppRTL } from './direction';
import i18next, { SUPPORTED_LANGUAGES, getCurrentLanguage, hasChosenLanguage } from './index';
import type { AppLanguage } from './index';

export type LinkLanguageDecision =
  | { readonly action: 'keep'; readonly reason: 'none' | 'same' | 'chosen' | 'direction' }
  | { readonly action: 'use'; readonly language: AppLanguage };

function isAppLanguage(value: string): value is AppLanguage {
  return Object.prototype.hasOwnProperty.call(SUPPORTED_LANGUAGES, value);
}

/**
 * The first supported language among the link's `lang` parameters, as the web
 * middleware reads it (the first valid one wins). Values are compared as
 * written: the backend writes a bare language code, so nothing is decoded and
 * a malformed escape cannot throw.
 */
export function linkLanguageOf(link: string): AppLanguage | undefined {
  const fragment = link.indexOf('#');
  const beforeFragment = fragment === -1 ? link : link.slice(0, fragment);
  const start = beforeFragment.indexOf('?');
  if (start === -1) return undefined;
  const query = beforeFragment.slice(start + 1);
  for (const pair of query.split('&')) {
    const separator = pair.indexOf('=');
    if (separator === -1 || pair.slice(0, separator) !== LINK_LANGUAGE_PARAM) continue;
    const value = pair.slice(separator + 1);
    if (isAppLanguage(value)) return value;
  }
  return undefined;
}

/** The rule above, over every input it reads. */
export function decideLinkLanguage(
  linked: AppLanguage | undefined,
  current: AppLanguage,
  chosenInApp: boolean,
  appIsRTL: boolean,
): LinkLanguageDecision {
  if (linked === undefined) return { action: 'keep', reason: 'none' };
  if (linked === current) return { action: 'keep', reason: 'same' };
  if (chosenInApp) return { action: 'keep', reason: 'chosen' };
  if ((SUPPORTED_LANGUAGES[linked].dir === 'rtl') !== appIsRTL) {
    return { action: 'keep', reason: 'direction' };
  }
  return { action: 'use', language: linked };
}

/**
 * Applies the link's language when the rule allows it. Called for every link
 * the app opens, before it is turned into a screen (linking.ts), so the
 * screen draws in its final language.
 */
export function applyLinkLanguage(link: string): LinkLanguageDecision {
  const decision = decideLinkLanguage(
    linkLanguageOf(link),
    getCurrentLanguage(),
    hasChosenLanguage(),
    isAppRTL(),
  );
  if (decision.action === 'use') {
    void i18next.changeLanguage(decision.language);
  }
  return decision;
}
