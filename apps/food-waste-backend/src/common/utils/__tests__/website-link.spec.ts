/**
 * A link to the website in an email carries the reader's language, when the
 * reader's language is known. The organization invitation (`/accept-invitation`)
 * is the one exception, on purpose: English-only HTML for a reader whose
 * language is unknown, left unprefixed for the web's cookie detection (spec
 * Decisions, T4). This spec covers `websiteLink` only, not that link.
 *
 * A path the Android app opens itself (an App Link, `AndroidManifest.xml`
 * `pathPrefix`) stays at the root and names the language in `?lang=`, which
 * the web middleware turns into `/{lang}{path}`; any other path is written
 * `/{locale}{path}` at once. `APP_LINK_PATHS` decides which, so it must list
 * exactly the manifest's paths: one the manifest has and the list lacks gets a
 * locale prefix, and every installed app then hands that link to the browser.
 * The same list must match the iOS `apple-app-site-association` (`paths`,
 * served by the web), or an iPhone hands the link to the browser.
 */
import { readFileSync } from 'node:fs';

import { ConfigService } from '@nestjs/config';

import { repoPath } from '../../../../test/helpers/repo-path';
import { APP_LOCALES } from '../../i18n/request-locale';
import { APP_LINK_PATHS, configuredWebsiteLink, websiteLink } from '../website-link';

const MANIFEST = repoPath('apps/mobile/android/app/src/main/AndroidManifest.xml');
const APPLE_APP_SITE_ASSOCIATION = repoPath(
  'apps/web/public/.well-known/apple-app-site-association',
);
const BASE = 'https://toofreshtowaste.com';

/** The `pathPrefix` of every `https` App Link on the site's host in the manifest. */
function manifestAppLinkPaths(): string[] {
  const xml = readFileSync(MANIFEST, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const paths: string[] = [];
  for (const [data] of xml.matchAll(/<data\b[^>]*>/g)) {
    const scheme = /android:scheme="([^"]*)"/.exec(data)?.[1];
    const host = /android:host="([^"]*)"/.exec(data)?.[1];
    const prefix = /android:pathPrefix="([^"]*)"/.exec(data)?.[1];
    if (scheme === 'https' && host === 'toofreshtowaste.com' && prefix) {
      paths.push(prefix);
    }
  }
  return paths.sort();
}

/**
 * The `paths` of every app in the web's `apple-app-site-association`, each a
 * prefix written `<path>*` (the iOS form of Android's `pathPrefix`).
 */
function appleAppLinkPaths(): string[] {
  const file = JSON.parse(readFileSync(APPLE_APP_SITE_ASSOCIATION, 'utf8')) as {
    applinks?: { details?: Array<{ paths?: unknown }> };
  };
  const paths: string[] = [];
  for (const detail of file.applinks?.details ?? []) {
    for (const path of Array.isArray(detail.paths) ? detail.paths : []) {
      if (typeof path !== 'string' || !path.endsWith('*')) {
        throw new Error(`apple-app-site-association path is not a prefix: ${String(path)}`);
      }
      paths.push(path.slice(0, -1));
    }
  }
  return paths.sort();
}

describe('APP_LINK_PATHS', () => {
  it("lists exactly the Android manifest's App Link paths", () => {
    const fromManifest = manifestAppLinkPaths();
    // The manifest was read and parsed: an empty list would pass any comparison.
    expect(fromManifest.length).toBeGreaterThan(0);
    expect([...APP_LINK_PATHS].sort()).toEqual(fromManifest);
  });

  it("lists exactly the iOS apple-app-site-association's paths", () => {
    const fromAssociation = appleAppLinkPaths();
    expect(fromAssociation.length).toBeGreaterThan(0);
    expect([...APP_LINK_PATHS].sort()).toEqual(fromAssociation);
  });
});

describe('websiteLink', () => {
  describe.each(APP_LOCALES)('in %s', locale => {
    it.each(['/verify-email', '/reset-password', '/login'])(
      '%s stays at the root, with the language in lang',
      path => {
        expect(websiteLink(BASE, locale, path)).toBe(`${BASE}${path}?lang=${locale}`);
      },
    );

    it('keeps the token first and encodes it', () => {
      expect(websiteLink(BASE, locale, '/reset-password', { token: 'a+b/c=d&e' })).toBe(
        `${BASE}/reset-password?token=a%2Bb%2Fc%3Dd%26e&lang=${locale}`,
      );
    });

    it.each(['/forgot-password', '/merchant/dashboard', '/merchant/reviews'])(
      '%s is written under the locale, with no lang',
      path => {
        expect(websiteLink(BASE, locale, path)).toBe(`${BASE}/${locale}${path}`);
      },
    );

    it('the home page is the locale itself', () => {
      expect(websiteLink(BASE, locale, '')).toBe(`${BASE}/${locale}`);
    });

    it('a page under the locale keeps its query', () => {
      expect(websiteLink(BASE, locale, '/merchant/dashboard', { tab: 'a b' })).toBe(
        `${BASE}/${locale}/merchant/dashboard?tab=a+b`,
      );
    });
  });

  it.each([
    // Android's pathPrefix matches anything that starts with it.
    ['/login/callback', `${BASE}/login/callback?lang=fr`],
    ['/verify-email-again', `${BASE}/verify-email-again?lang=fr`],
    // Not a prefix of the path: a page like any other.
    ['/my/login', `${BASE}/fr/my/login`],
  ])('treats %s the way the manifest does', (path, expected) => {
    expect(websiteLink(BASE, 'fr', path)).toBe(expected);
  });

  it.each([`${BASE}/`, `${BASE}//`])('never doubles the slash after %s', base => {
    expect(websiteLink(base, 'ar', '/login')).toBe(`${BASE}/login?lang=ar`);
    expect(websiteLink(base, 'ar', '/forgot-password')).toBe(`${BASE}/ar/forgot-password`);
  });
});

describe('configuredWebsiteLink', () => {
  const config = (env: Record<string, string>) => new ConfigService(env);

  it("is the link on the configured website, in the reader's language", () => {
    expect(
      configuredWebsiteLink(config({ WEB_FRONTEND_URL: BASE }), 'ar', '/merchant/orders/42'),
    ).toBe(`${BASE}/ar/merchant/orders/42`);
  });

  it('trims the address and keeps the query, as websiteLink writes it', () => {
    expect(
      configuredWebsiteLink(config({ WEB_FRONTEND_URL: `  ${BASE}/ ` }), 'fr', '/login', {
        next: '/x',
      }),
    ).toBe(`${BASE}/login?next=%2Fx&lang=fr`);
  });

  it('is no link when the address is not set', () => {
    expect(configuredWebsiteLink(config({}), 'en', '/merchant/dashboard')).toBeUndefined();
  });

  it.each(['', '   '])('is no link when the address is blank (%p)', blank => {
    expect(
      configuredWebsiteLink(config({ WEB_FRONTEND_URL: blank }), 'en', '/merchant/dashboard'),
    ).toBeUndefined();
  });
});
