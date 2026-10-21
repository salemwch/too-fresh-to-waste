/**
 * Store-link resolution.
 *
 * The module reads `process.env` once at import time, because Next.js inlines
 * `NEXT_PUBLIC_*` at build time and a per-call lookup would not be substituted
 * in the browser bundle. That makes it awkward to test by assignment, so each
 * case sets the env and re-imports through `jest.isolateModules`, which is the
 * only way to observe a different build-time value.
 */

type StoreLinks = typeof import('@/lib/app-store-links');

function loadWith(env: { android?: string; ios?: string }): StoreLinks {
  const prevAndroid = process.env['NEXT_PUBLIC_PLAY_STORE_URL'];
  const prevIos = process.env['NEXT_PUBLIC_APP_STORE_URL'];

  if (env.android === undefined) delete process.env['NEXT_PUBLIC_PLAY_STORE_URL'];
  else process.env['NEXT_PUBLIC_PLAY_STORE_URL'] = env.android;

  if (env.ios === undefined) delete process.env['NEXT_PUBLIC_APP_STORE_URL'];
  else process.env['NEXT_PUBLIC_APP_STORE_URL'] = env.ios;

  let mod!: StoreLinks;
  jest.isolateModules(() => {
    // `require`, not `import`: the module snapshots `process.env` at import
    // time, so observing a different value needs a genuinely fresh evaluation
    // inside the isolated registry. A static import is hoisted and evaluated
    // once, which would make every case here read the same env.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('@/lib/app-store-links') as StoreLinks;
  });

  if (prevAndroid === undefined) delete process.env['NEXT_PUBLIC_PLAY_STORE_URL'];
  else process.env['NEXT_PUBLIC_PLAY_STORE_URL'] = prevAndroid;
  if (prevIos === undefined) delete process.env['NEXT_PUBLIC_APP_STORE_URL'];
  else process.env['NEXT_PUBLIC_APP_STORE_URL'] = prevIos;

  return mod;
}

const PLAY = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app';
const APPLE = 'https://apps.apple.com/tn/app/too-fresh-to-waste/id123456789';

describe('getStoreUrl', () => {
  it('links Google Play with no variable set, and leaves the App Store on the modal', () => {
    // Android is published: a build without the variable (local, preview) must
    // not tell visitors the app is "coming soon".
    const m = loadWith({});

    expect(m.getStoreUrl('android')).toBe(PLAY);
    expect(m.getStoreUrl('ios')).toBeNull();
  });

  it('treats an empty or whitespace value as unset', () => {
    // A Vercel variable created but left blank is the likely real-world case.
    expect(loadWith({ android: '' }).getStoreUrl('android')).toBe(PLAY);
    expect(loadWith({ android: '   ' }).getStoreUrl('android')).toBe(PLAY);
    expect(loadWith({ ios: '   ' }).getStoreUrl('ios')).toBeNull();
  });

  it('lets the variable override the committed Play URL', () => {
    const other = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.beta';

    expect(loadWith({ android: other }).getStoreUrl('android')).toBe(other);
  });

  it('resolves a valid Play Store URL', () => {
    expect(loadWith({ android: PLAY }).getStoreUrl('android')).toBe(PLAY);
  });

  it('resolves a valid App Store URL', () => {
    expect(loadWith({ ios: APPLE }).getStoreUrl('ios')).toBe(APPLE);
  });

  it('keeps the platforms independent', () => {
    // The expected launch state: Android published, iOS not built yet.
    const m = loadWith({ android: PLAY });

    expect(m.getStoreUrl('android')).toBe(PLAY);
    expect(m.getStoreUrl('ios')).toBeNull();
  });

  describe('rejects a value that is not a real store URL', () => {
    it.each([
      ['not a URL at all', 'toofreshtowaste'],
      ['http rather than https', 'http://play.google.com/store/apps/details?id=x'],
      ['a lookalike host', 'https://play.google.com.evil.test/store/apps/details?id=x'],
      ['some other site', 'https://example.com/download'],
      ['a javascript: URL', 'javascript:alert(1)'],
      ['the wrong store for the platform', APPLE],
      // Right host, but not one listing: every Play button would open these.
      ['the Play homepage', 'https://play.google.com/'],
      ['a listing URL with no id', 'https://play.google.com/store/apps/details'],
      ['a Play search page', 'https://play.google.com/store/search?q=too+fresh'],
    ])('%s', (_label, value) => {
      // A mistyped variable must never become a live anchor pointing at
      // whatever was pasted: Android falls back to the published listing.
      expect(loadWith({ android: value }).getStoreUrl('android')).toBe(PLAY);
    });

    it.each([
      ['not a URL at all', 'toofreshtowaste'],
      ['http rather than https', 'http://apps.apple.com/tn/app/x/id1'],
      ['a lookalike host', 'https://apps.apple.com.evil.test/tn/app/x/id1'],
      ['a javascript: URL', 'javascript:alert(1)'],
      ['the wrong store for the platform', PLAY],
      ['the App Store homepage', 'https://apps.apple.com/'],
    ])('iOS: %s keeps the launch modal', (_label, value) => {
      expect(loadWith({ ios: value }).getStoreUrl('ios')).toBeNull();
    });
  });

  it('accepts the itunes.apple.com legacy host for iOS', () => {
    const legacy = 'https://itunes.apple.com/tn/app/too-fresh-to-waste/id123456789';

    expect(loadWith({ ios: legacy }).getStoreUrl('ios')).toBe(legacy);
  });
});

describe('getPrimaryStoreUrl', () => {
  it('is the published Play listing with no variable set', () => {
    expect(loadWith({}).getPrimaryStoreUrl()).toBe(PLAY);
  });

  it('follows Android, the only platform this app ships', () => {
    expect(loadWith({ android: PLAY }).getPrimaryStoreUrl()).toBe(PLAY);
  });

  it('stays on Google Play when iOS is set too', () => {
    // A generic CTA must not send an Android majority to the App Store.
    expect(loadWith({ ios: APPLE }).getPrimaryStoreUrl()).toBe(PLAY);
  });
});

describe('isAppleMobileDevice', () => {
  const realUa = navigator.userAgent;
  const realTouch = navigator.maxTouchPoints;
  const as = (userAgent: string, maxTouchPoints = 0) => {
    Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: maxTouchPoints,
      configurable: true,
    });
  };
  afterEach(() => as(realUa, realTouch));

  it.each([
    [
      'an iPhone',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      5,
      true,
    ],
    [
      'an iPad on iPadOS, which reports a Mac with touch',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      5,
      true,
    ],
    [
      'a Mac with no touch screen',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      0,
      false,
    ],
    [
      'an Android phone',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/129.0 Mobile',
      5,
      false,
    ],
    [
      'a Windows desktop',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/129.0',
      0,
      false,
    ],
  ])('%s', (_label, ua, touch, expected) => {
    as(ua, touch);
    expect(loadWith({}).isAppleMobileDevice()).toBe(expected);
  });
});
