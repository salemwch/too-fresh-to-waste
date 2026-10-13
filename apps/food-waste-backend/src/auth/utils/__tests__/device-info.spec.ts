/**
 * The device labels the sessions list shows, from real user agents.
 *
 * Two parsers used to exist. AuthService's checked "linux" before "android"
 * and "mac os" before "iphone", so every Android phone read as Linux and
 * every iPhone as macOS; SessionManagementService's checked "chrome" before
 * "edge", so Edge read as Chrome. These cases pin the order that gets both
 * right.
 */

import { browserOf, deviceInfoFrom, platformOf } from '../device-info';

const UA = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
  operaWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 OPR/114.0.0.0',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  chromeIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1',
  firefoxIpad:
    'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15',
  reactNativeAndroid: 'okhttp/4.12.0',
} as const;

describe('platformOf and browserOf', () => {
  it.each([
    ['Chrome on Windows', UA.chromeWindows, 'Windows', 'Chrome'],
    ['Edge on Windows', UA.edgeWindows, 'Windows', 'Edge'],
    ['Opera on Windows', UA.operaWindows, 'Windows', 'Opera'],
    ['Firefox on Linux', UA.firefoxLinux, 'Linux', 'Firefox'],
    ['Safari on a Mac', UA.safariMac, 'macOS', 'Safari'],
    ['Chrome on Android', UA.chromeAndroid, 'Android', 'Chrome'],
    ['Safari on an iPhone', UA.safariIphone, 'iOS', 'Safari'],
    ['Chrome on an iPhone', UA.chromeIphone, 'iOS', 'Chrome'],
    ['Firefox on an iPad', UA.firefoxIpad, 'iOS', 'Firefox'],
  ])('%s', (_device, userAgent, platform, browser) => {
    expect(platformOf(userAgent)).toBe(platform);
    expect(browserOf(userAgent)).toBe(browser);
  });

  it.each([
    ['the app (an HTTP library, not a browser)', UA.reactNativeAndroid],
    ['an empty user agent', ''],
    ['no user agent', undefined],
  ])('names nothing for %s', (_case, userAgent) => {
    expect(platformOf(userAgent)).toBeUndefined();
    expect(browserOf(userAgent)).toBeUndefined();
  });
});

describe('deviceInfoFrom', () => {
  it('records the address, the user agent, and what it names', () => {
    expect(deviceInfoFrom({ ipAddress: '203.0.113.7', userAgent: UA.chromeAndroid })).toEqual({
      ipAddress: '203.0.113.7',
      userAgent: UA.chromeAndroid,
      platform: 'Android',
      browser: 'Chrome',
    });
  });

  it('leaves out what an unrecognised user agent does not name, instead of writing "unknown"', () => {
    const info = deviceInfoFrom({ ipAddress: '203.0.113.7', userAgent: UA.reactNativeAndroid });

    expect(info).toEqual({ ipAddress: '203.0.113.7', userAgent: UA.reactNativeAndroid });
    expect(info).not.toHaveProperty('platform');
    expect(info).not.toHaveProperty('browser');
  });

  it('marks a request with no details as unknown, as before', () => {
    expect(deviceInfoFrom(undefined)).toEqual({ ipAddress: 'unknown', userAgent: 'unknown' });
  });
});
