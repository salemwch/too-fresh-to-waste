import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'react-native-localize';
import 'intl-pluralrules';

import { mmkvStorage } from '@/storage/mmkv';
import { persistNativeDirection, setAppDirection } from './direction';
import { FALLBACK_LANGUAGE } from './fallbackLanguage';
import en from './locales/en.json';
import fr from './locales/fr.json';
import ar from './locales/ar.json';

const STORAGE_KEY = 'app-language';

/**
 * `nativeLabel` is the language's own name and never changes. `labelKey` names
 * it in the user's current language (screen readers); translate it where it is
 * read, never here, since this runs before any language switch.
 */
export const SUPPORTED_LANGUAGES = {
  en: { labelKey: 'settings.languageName.en', nativeLabel: 'English', dir: 'ltr' },
  fr: { labelKey: 'settings.languageName.fr', nativeLabel: 'Français', dir: 'ltr' },
  ar: { labelKey: 'settings.languageName.ar', nativeLabel: 'العربية', dir: 'rtl' },
} as const;

export type AppLanguage = keyof typeof SUPPORTED_LANGUAGES;

function getStoredLanguage(): AppLanguage | undefined {
  const stored = mmkvStorage.getString(STORAGE_KEY);
  if (stored && stored in SUPPORTED_LANGUAGES) {
    return stored as AppLanguage;
  }
  return undefined;
}

/** True once the user picked a language in Settings; until then the app follows the device. */
export function hasChosenLanguage(): boolean {
  return getStoredLanguage() !== undefined;
}

export function setStoredLanguage(lang: AppLanguage): void {
  mmkvStorage.setString(STORAGE_KEY, lang);
}

function detectDeviceLanguage(): AppLanguage {
  try {
    const locales = getLocales();
    for (const locale of locales) {
      const code = locale.languageCode as string;
      if (code in SUPPORTED_LANGUAGES) {
        return code as AppLanguage;
      }
    }
  } catch {
    // react-native-localize not available (e.g. in tests)
  }
  return 'en';
}

export function getCurrentLanguage(): AppLanguage {
  return (i18next.language as AppLanguage) ?? 'en';
}

const initialLanguage = getStoredLanguage() ?? detectDeviceLanguage();

const shouldBeRTL = initialLanguage === 'ar';

/*
 * Published BEFORE the platform call below, and it is what the rest of the app
 * branches on. `I18nManager.isRTL` is not usable for that: it keeps the value
 * the PROCESS started with, so after an in-app language change it disagrees
 * with the layout the user is looking at for the rest of the session. See
 * `./direction.ts` for the measurements.
 */
setAppDirection(shouldBeRTL ? 'rtl' : 'ltr');

// Unconditional, not only when `I18nManager.isRTL` disagrees: see
// `persistNativeDirection` for the startup cost the defaults carry.
persistNativeDirection(shouldBeRTL ? 'rtl' : 'ltr');

i18next.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    fr: { translation: fr },
    ar: { translation: ar },
  },
  lng: initialLanguage,
  fallbackLng: FALLBACK_LANGUAGE,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

/**
 * The configured i18next instance.
 *
 * Import this (not `i18next` directly) from non-component modules that need to
 * translate outside the React tree — importing from here guarantees the `init`
 * above has run. Inside components always prefer `useTranslation()`, which
 * re-renders on language change; this instance does not.
 */
export default i18next;
