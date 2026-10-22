/**
 * Deep-link query parsing.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every param in linkingConfig arrives through React Navigation's
 * getStateFromPath, which parses the query string with `query-string`, which
 * decodes each value with `decode-uri-component`. That decoder carries an
 * accepted advisory, GHSA-vcc3-ghjq-m6fr, recorded in
 * .claude/rules/dependencies.md. This suite is the evidence behind that
 * acceptance and the guard for the day it can be revisited.
 *
 * The patched 0.5.0 is ESM-only, and query-string 7.1.3 is CommonJS doing
 * `const decodeComponent = require('decode-uri-component')`. Under 0.5.0 that
 * yields the module namespace, so decodeComponent is an object, not a
 * function, and EVERY deep link carrying a query param throws
 * "decodeComponent is not a function". It bundles and type-checks cleanly, so
 * only a test that actually parses a path can see it - which is why 9 of the
 * cases below failed on 0.5.0 and pass on 0.2.2.
 *
 * What rides on this is not cosmetic: `token` drives password reset and email
 * verification. A token that decodes wrong is a reset link that silently stops
 * working, in production, on real users' email.
 *
 * WHAT IS ASSERTED
 * ----------------
 * The four query-bearing routes, plus the decoder's edge classes: values that
 * need no decoding, values that do, and malformed percent-encoding - which is
 * the exact input class the advisory is about. Malformed input must come back
 * as something, not throw, because a crash on a hostile link is the failure
 * mode that actually matters here.
 *
 * Driven through getStateFromPath rather than by calling decode-uri-component
 * directly, so it tests the seam the app actually uses. Mocking query-string
 * or the decoder here would assert nothing about deep links.
 *
 * UPDATE 2026-10-07
 * -----------------
 * @react-navigation/core 7.23 replaced query-string with its own
 * `queryString.js` (react-navigation 370b51308), so decode-uri-component is no
 * longer in the tree and GHSA-vcc3-ghjq-m6fr left `ignoreGhsas`. The new
 * decoder keeps the semantics asserted below (`+` as space, repeated keys as
 * arrays, decodeURIComponent per value) and decodes malformed input with a
 * bounded UTF-8 pattern instead of retrying. The suite stays the gate: the
 * decoder is still third-party code on the path of every reset link, and the
 * advisory's input class - hostile percent-encoding - now has to be handled by
 * that code, which the last case pins down.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getStateFromPath } from '@react-navigation/native';

import { linkingConfig } from '../linking';

import type { NavigationState, PartialState } from '@react-navigation/native';

type AnyState = PartialState<NavigationState> | NavigationState | undefined;

// getStateFromPath's own options type is narrower than LinkingOptions['config']
// under exactOptionalPropertyTypes (it wants `initialRouteName?: string`, while
// the param list keys as string | number). The runtime shape is the same object
// React Navigation is handed in production, so this cast changes nothing that
// is executed.
type PathOptions = Parameters<typeof getStateFromPath>[1];
const config = linkingConfig.config as unknown as PathOptions;

type ScreenMap = Record<string, { screens?: Record<string, unknown> } | undefined>;

/** Walks the nested navigator state and returns the named route's params. */
function paramsFor(state: AnyState, routeName: string): Record<string, unknown> | undefined {
  if (!state?.routes) return undefined;
  for (const route of state.routes) {
    if (route.name === routeName) {
      return route.params as Record<string, unknown> | undefined;
    }
    const nested = paramsFor(route.state as AnyState, routeName);
    if (nested) return nested;
  }
  return undefined;
}

const parse = (path: string) => getStateFromPath(path, config);

describe('deep-link config', () => {
  it('declares the query-bearing auth routes, so the cases below cannot pass vacuously', () => {
    const authScreens = (linkingConfig.config?.screens as ScreenMap | undefined)?.['AuthStack']
      ?.screens;
    expect(authScreens).toBeDefined();
    for (const name of ['ResetPassword', 'VerifyEmail', 'Register', 'VerifyPhone']) {
      expect(Object.keys(authScreens ?? {})).toContain(name);
    }
  });

  it('accepts the universal-link origin and the app scheme', () => {
    // A prefix dropped here means email links open the browser, not the app.
    expect(linkingConfig.prefixes).toEqual(
      expect.arrayContaining(['toofreshtowaste://', 'https://toofreshtowaste.com']),
    );
  });
});

describe('every custom scheme the app accepts is registered with the OS', () => {
  // React Navigation only sees a link the OS hands to the app. A scheme in
  // `prefixes` that the manifest or Info.plist does not declare parses in this
  // suite and never arrives on a phone: the OS has no app to open it with.
  const appRoot = join(__dirname, '../../..');
  const androidManifest = readFileSync(
    join(appRoot, 'android/app/src/main/AndroidManifest.xml'),
    'utf8',
  );
  const iosInfoPlist = readFileSync(join(appRoot, 'ios/FoodWasteApp/Info.plist'), 'utf8');

  const customSchemes = linkingConfig.prefixes
    .filter(prefix => !prefix.startsWith('https://'))
    .map(prefix => prefix.replace('://', ''));

  it('has custom schemes to check, so the cases below cannot pass vacuously', () => {
    expect(customSchemes.length).toBeGreaterThan(0);
  });

  it.each(customSchemes)('declares %s:// in AndroidManifest.xml', scheme => {
    expect(androidManifest).toContain(`<data android:scheme="${scheme}" />`);
  });

  it.each(customSchemes)('declares %s:// in Info.plist CFBundleURLSchemes', scheme => {
    expect(iosInfoPlist).toMatch(
      // Inside a CFBundleURLSchemes array: stops at its </array>.
      new RegExp(
        `<key>CFBundleURLSchemes</key>\\s*<array>(?:(?!</array>)[^])*<string>${scheme}</string>`,
      ),
    );
  });

  it('declares no custom scheme the app does not accept', () => {
    // A scheme left in the manifest or Info.plist after it left `prefixes`
    // opens the app on a link React Navigation then ignores.
    const android = [...androidManifest.matchAll(/<data android:scheme="([^"]+)"/g)]
      .map(m => m[1])
      .filter(scheme => scheme !== 'https');
    // Google Sign-In's reversed client id is the SDK's own return scheme.
    const ios = [
      ...iosInfoPlist.matchAll(/<key>CFBundleURLSchemes<\/key>\s*<array>([^]*?)<\/array>/g),
    ]
      .flatMap(m => [...(m[1] ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map(s => s[1]))
      .filter(scheme => !scheme?.startsWith('com.googleusercontent.apps.'));
    const expected = [...customSchemes].sort();
    expect([...new Set(android)].sort()).toEqual(expected);
    expect([...new Set(ios)].sort()).toEqual(expected);
  });
});

describe('the links the web and backend build use a scheme the app accepts', () => {
  // These are built outside the app, so nothing else compares them with it.
  const repoRoot = join(__dirname, '../../../../..');
  const schemeIn = (file: string, pattern: RegExp): string | undefined =>
    pattern.exec(readFileSync(join(repoRoot, file), 'utf8'))?.[1];

  it.each([
    [
      'the web "open the app" links',
      'apps/web/src/lib/mobile-app-link.ts',
      /MOBILE_APP_SCHEME = '([^']+)'/,
    ],
    [
      'the backend Konnect return default',
      'apps/food-waste-backend/src/config/env.validation.ts',
      /MOBILE_DEEP_LINK: Joi\.string\(\)\.default\('([^']+)'\)/,
    ],
    [
      'the Konnect service fallback',
      'apps/food-waste-backend/src/payments/services/konnect-order.service.ts',
      /get<string>\('MOBILE_DEEP_LINK', '([^']+)'\)/,
    ],
  ])('%s', (_label, file, pattern) => {
    const scheme = schemeIn(file, pattern);
    expect(scheme).toBeDefined();
    expect(linkingConfig.prefixes).toContain(`${scheme}://`);
  });
});

describe('Android and iOS are the same app to the website', () => {
  // App Links (assetlinks.json) and Universal Links (apple-app-site-association)
  // only open the app whose id the website names, on the paths it lists. The
  // three ids and the two path lists live in three projects; nothing else
  // compares them.
  const repoRoot = join(__dirname, '../../../../..');
  const read = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');

  const androidId = /applicationId "([^"]+)"/.exec(
    read('apps/mobile/android/app/build.gradle'),
  )?.[1];
  const iosIds = [
    ...read('apps/mobile/ios/FoodWasteApp.xcodeproj/project.pbxproj').matchAll(
      /PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g,
    ),
  ].map(m => m[1]);
  const aasa = JSON.parse(read('apps/web/public/.well-known/apple-app-site-association')) as {
    applinks: { details: Array<{ appID: string; paths: string[] }> };
  };
  const aasaApp = aasa.applinks.details[0];

  it('uses one bundle id: Android, the iOS project (Debug and Release) and the website', () => {
    expect(androidId).toBe('com.toofreshtowaste.app');
    expect(iosIds).toEqual([androidId, androidId]);
    // appID is "<Apple Team ID>.<bundle id>".
    expect(aasaApp?.appID.split('.').slice(1).join('.')).toBe(androidId);
  });

  it('opens on iOS every website path that opens the app on Android', () => {
    const appLinkPaths = [
      ...read('apps/mobile/android/app/src/main/AndroidManifest.xml').matchAll(
        /android:host="toofreshtowaste\.com"\s+android:pathPrefix="([^"]+)"/g,
      ),
    ].map(m => `${m[1]}*`);
    expect(appLinkPaths.length).toBeGreaterThan(0);
    expect([...(aasaApp?.paths ?? [])].sort()).toEqual(appLinkPaths.sort());
  });
});

describe('query params reach the screen that needs them', () => {
  it('carries the reset-password token', () => {
    const params = paramsFor(parse('reset-password?token=abc123'), 'ResetPassword');
    expect(params).toEqual(expect.objectContaining({ token: 'abc123' }));
  });

  it('carries both verify-email params', () => {
    // status is set by the web fallback redirect; token by the email link.
    const params = paramsFor(parse('verify-email?token=xyz789&status=success'), 'VerifyEmail');
    expect(params).toEqual(expect.objectContaining({ token: 'xyz789', status: 'success' }));
  });

  it('carries the register referral code', () => {
    const params = paramsFor(parse('register?referralCode=FRIEND50'), 'Register');
    expect(params).toEqual(expect.objectContaining({ referralCode: 'FRIEND50' }));
  });

  it('leaves the token absent rather than empty when the link carries no query', () => {
    // ResetPassword must be able to tell "no token" from "token: ''", because
    // one is a malformed link and the other is a link it should reject.
    const params = paramsFor(parse('reset-password'), 'ResetPassword');
    expect(params?.['token']).toBeUndefined();
  });
});

describe('percent-decoding, the behaviour that blocks the 0.5.0 upgrade', () => {
  it('returns a token that needs no decoding byte for byte', () => {
    // Base64url tokens are the common case and contain nothing to decode.
    const token = 'eyJhbGciOiJIUzI1NiJ9.abc-_123'; // gitleaks:allow - fabricated token in a deep-link parsing test
    const params = paramsFor(parse(`reset-password?token=${token}`), 'ResetPassword');
    expect(params?.['token']).toBe(token);
  });

  it('decodes a percent-encoded token back to its original bytes', () => {
    // Standard base64 tokens carry + / and =, which are encoded in a query.
    const raw = 'a+b/c=d';
    const params = paramsFor(
      parse(`reset-password?token=${encodeURIComponent(raw)}`),
      'ResetPassword',
    );
    expect(params?.['token']).toBe(raw);
  });

  it('decodes multi-byte UTF-8 in a referral code', () => {
    const raw = 'café-تونس';
    const params = paramsFor(parse(`register?referralCode=${encodeURIComponent(raw)}`), 'Register');
    expect(params?.['referralCode']).toBe(raw);
  });

  it('applies the explicit decodeURIComponent on verify-phone', () => {
    // This route decodes a second time in its own parse function, so a
    // Tunisian number written as %2B216... must arrive as +216...
    const params = paramsFor(parse('verify-phone?phoneNumber=%2B21612345678'), 'VerifyPhone');
    expect(params?.['phoneNumber']).toBe('+21612345678');
  });

  it('does not throw on malformed percent-encoding, the advisory input class', () => {
    // A truncated escape is exactly what a hostile or mangled link contains.
    // The requirement is that the app survives it and the user sees the
    // screen's own invalid-token handling, not a crash on launch.
    expect(() => parse('reset-password?token=%E0%A4%A')).not.toThrow();
    const params = paramsFor(parse('reset-password?token=%E0%A4%A'), 'ResetPassword');
    expect(typeof params?.['token']).toBe('string');
  });

  it('does not throw on a lone percent sign', () => {
    expect(() => parse('reset-password?token=100%')).not.toThrow();
  });

  it('parses a long hostile query in bounded time, the advisory failure mode', () => {
    // GHSA-vcc3-ghjq-m6fr was a hang, not a throw: a link packed with
    // malformed escapes pinned the JS thread while the decoder retried. A
    // reset link is opened from email, so the app must stay responsive on one.
    // ~100 KB of truncated three-byte escapes; a linear decoder handles it in a
    // few milliseconds, so the 1 s bound only fails on a pathological one.
    const hostile = `${'%E0%A4'.repeat(16_000)}%A`;
    const start = performance.now();
    const params = paramsFor(parse(`reset-password?token=${hostile}`), 'ResetPassword');
    const elapsedMs = performance.now() - start;

    expect(typeof params?.['token']).toBe('string');
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
