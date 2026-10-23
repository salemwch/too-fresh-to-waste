/**
 * What the network banner says.
 *
 * The device being offline wins over a request that failed: it is the cause
 * the user can act on. A failed request names its cause with a translation key
 * (`networkBannerKeyFor`), and the key is translated here, at render, so a
 * language switch while the banner shows changes its text too.
 */

import type { Translate } from '@/i18n/translate';

export function networkBannerMessage(
  isDeviceOffline: boolean,
  networkErrorKey: string | null,
  t: Translate,
): string {
  if (isDeviceOffline) return t('common.noInternetConnection', {});
  return networkErrorKey !== null ? t(networkErrorKey, {}) : '';
}
