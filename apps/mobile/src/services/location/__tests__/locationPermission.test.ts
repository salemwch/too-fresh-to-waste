/**
 * Location access, read the way each platform exposes it. The answers are the
 * library's own constants (its mock, via jest.setup.js); only the calls are
 * driven here.
 */

import { Platform } from 'react-native';
import {
  PERMISSIONS,
  RESULTS,
  check,
  checkLocationAccuracy,
  checkMultiple,
  request,
  requestLocationAccuracy,
  requestMultiple,
} from 'react-native-permissions';

import { requestPreciseLocation } from '@/native/LastKnownLocation';

import {
  PRECISE_LOCATION_PURPOSE_KEY,
  checkLocationAccess,
  recheckedNext,
  requestLocationAccess,
  requestPreciseAccess,
  toPermissionStatus,
  type LocationAccess,
} from '../locationPermission';

jest.mock('react-native-permissions', () => {
  const actual = jest.requireActual('react-native-permissions/mock');
  return {
    ...actual,
    check: jest.fn(),
    checkMultiple: jest.fn(),
    request: jest.fn(),
    requestMultiple: jest.fn(),
    checkLocationAccuracy: jest.fn(),
    requestLocationAccuracy: jest.fn(),
  };
});

// The app's own module: the Android upgrade request (both libraries drop the
// COARSE already granted). `null` is "cannot ask": iOS, an older build.
jest.mock('@/native/LastKnownLocation', () => ({
  requestPreciseLocation: jest.fn(),
}));

const FINE = PERMISSIONS.ANDROID.ACCESS_FINE_LOCATION;
const COARSE = PERMISSIONS.ANDROID.ACCESS_COARSE_LOCATION;
const WHEN_IN_USE = PERMISSIONS.IOS.LOCATION_WHEN_IN_USE;

// Platform.select is what decides; the jest preset fixes it to iOS whatever OS says.
const onPlatform = (os: 'ios' | 'android') => {
  jest
    .spyOn(Platform, 'select')
    .mockImplementation(
      (spec: Record<string, unknown>) => (os in spec ? spec[os] : spec['default']) as never,
    );
};

const answers = (fine: string, coarse: string) => ({ [FINE]: fine, [COARSE]: coarse }) as never;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.mocked(check).mockReset();
  jest.mocked(checkMultiple).mockReset();
  jest.mocked(request).mockReset();
  jest.mocked(requestMultiple).mockReset();
  jest.mocked(checkLocationAccuracy).mockReset().mockResolvedValue('full');
  jest.mocked(requestLocationAccuracy).mockReset();
  jest.mocked(requestPreciseLocation).mockReset().mockResolvedValue(null);
});

const PRECISE: LocationAccess = { grant: 'precise', next: 'none' };

describe('on Android', () => {
  beforeEach(() => onPlatform('android'));

  it.each([
    // FINE wins whatever COARSE says.
    [RESULTS.GRANTED, RESULTS.GRANTED, PRECISE],
    // "Approximate" in the system dialog: COARSE alone.
    [RESULTS.DENIED, RESULTS.GRANTED, { grant: 'approximate', next: 'ask' }],
    [RESULTS.BLOCKED, RESULTS.GRANTED, { grant: 'approximate', next: 'settings' }],
    [RESULTS.UNAVAILABLE, RESULTS.GRANTED, { grant: 'approximate', next: 'none' }],
    [RESULTS.DENIED, RESULTS.DENIED, { grant: 'none', next: 'ask' }],
    [RESULTS.BLOCKED, RESULTS.BLOCKED, { grant: 'none', next: 'settings' }],
    [RESULTS.DENIED, RESULTS.BLOCKED, { grant: 'none', next: 'settings' }],
    // No location on the device: nothing the user can do in the app or settings.
    [RESULTS.UNAVAILABLE, RESULTS.UNAVAILABLE, { grant: 'none', next: 'none' }],
  ])('reads FINE %s and COARSE %s', async (fine, coarse, expected) => {
    jest.mocked(checkMultiple).mockResolvedValue(answers(fine, coarse));
    jest.mocked(requestMultiple).mockResolvedValue(answers(fine, coarse));

    await expect(checkLocationAccess()).resolves.toEqual(expected);
    await expect(requestLocationAccess()).resolves.toEqual(expected);
  });

  it('asks for precise and approximate in one request, never FINE alone', async () => {
    jest.mocked(requestMultiple).mockResolvedValue(answers(RESULTS.GRANTED, RESULTS.GRANTED));

    await requestLocationAccess();

    // FINE alone is ignored on some Android 12 releases (developer.android.com).
    expect(requestMultiple).toHaveBeenCalledWith([FINE, COARSE]);
    expect(request).not.toHaveBeenCalled();
  });

  it('checks both without asking', async () => {
    jest.mocked(checkMultiple).mockResolvedValue(answers(RESULTS.DENIED, RESULTS.DENIED));

    await checkLocationAccess();

    expect(checkMultiple).toHaveBeenCalledWith([FINE, COARSE]);
    expect(requestMultiple).not.toHaveBeenCalled();
  });
});

describe('on iOS', () => {
  beforeEach(() => onPlatform('ios'));

  it.each([
    [RESULTS.GRANTED, PRECISE],
    [RESULTS.LIMITED, PRECISE],
    // Not asked yet.
    [RESULTS.DENIED, { grant: 'none', next: 'ask' }],
    // Refused: only the app's settings page can change it.
    [RESULTS.BLOCKED, { grant: 'none', next: 'settings' }],
    // Restricted, or Location Services off for the whole phone: the app's
    // settings page changes neither, so no settings action.
    [RESULTS.UNAVAILABLE, { grant: 'none', next: 'none' }],
    ['something-new', { grant: 'none', next: 'ask' }],
  ])('reads %s', async (result, expected) => {
    jest.mocked(check).mockResolvedValue(result as never);
    jest.mocked(request).mockResolvedValue(result as never);

    await expect(checkLocationAccess()).resolves.toEqual(expected);
    await expect(requestLocationAccess()).resolves.toEqual(expected);
    expect(check).toHaveBeenCalledWith(WHEN_IN_USE);
    expect(request).toHaveBeenCalledWith(WHEN_IN_USE);
  });

  it('reads a grant with Precise off as approximate, which a tap can ask to raise', async () => {
    jest.mocked(check).mockResolvedValue(RESULTS.GRANTED);
    jest.mocked(checkLocationAccuracy).mockResolvedValue('reduced');

    await expect(checkLocationAccess()).resolves.toEqual({ grant: 'approximate', next: 'ask' });
  });

  // The app's minimum iOS (15.1) has reduced accuracy, so a failed read is an
  // error, never "too old to have it": precise would take a fix kilometres
  // off as the door.
  it('reads a grant as approximate, never precise, when the accuracy cannot be read', async () => {
    jest.mocked(check).mockResolvedValue(RESULTS.GRANTED);
    jest.mocked(checkLocationAccuracy).mockRejectedValue(new Error('no handler'));

    await expect(checkLocationAccess()).resolves.toEqual({ grant: 'approximate', next: 'ask' });
  });

  it('reads no accuracy for a refusal', async () => {
    jest.mocked(check).mockResolvedValue(RESULTS.BLOCKED);

    await checkLocationAccess();

    expect(checkLocationAccuracy).not.toHaveBeenCalled();
  });
});

describe('toPermissionStatus (the location slice)', () => {
  it.each([
    [PRECISE, 'granted'],
    // Nearby offers need no door: an approximate place browses.
    [{ grant: 'approximate', next: 'ask' }, 'granted'],
    [{ grant: 'none', next: 'ask' }, 'denied'],
    [{ grant: 'none', next: 'settings' }, 'blocked'],
    // Restricted: no prompt and no settings page changes it.
    [{ grant: 'none', next: 'none' }, 'restricted'],
  ] as const)('reads %j as %s', (access, expected) => {
    expect(toPermissionStatus(access)).toBe(expected);
  });
});

describe('requestPreciseAccess (a tap over an approximate grant)', () => {
  describe('on iOS', () => {
    beforeEach(() => onPlatform('ios'));

    it('asks for temporary full accuracy with the Info.plist purpose key, and reads the answer', async () => {
      jest.mocked(requestLocationAccuracy).mockResolvedValue('full');

      await expect(requestPreciseAccess()).resolves.toEqual(PRECISE);
      expect(requestLocationAccuracy).toHaveBeenCalledWith({
        purposeKey: PRECISE_LOCATION_PURPOSE_KEY,
      });
      expect(PRECISE_LOCATION_PURPOSE_KEY).toBe('PreciseDeliveryPoint');
      expect(requestPreciseLocation).not.toHaveBeenCalled();
      // Never the first-time prompt: it shows nothing over a grant.
      expect(request).not.toHaveBeenCalled();
    });

    it('stays approximate when the user keeps it approximate', async () => {
      jest.mocked(requestLocationAccuracy).mockResolvedValue('reduced');

      await expect(requestPreciseAccess()).resolves.toEqual({ grant: 'approximate', next: 'ask' });
    });

    it('reads the access again when the request fails, instead of assuming either way', async () => {
      jest.mocked(requestLocationAccuracy).mockRejectedValue(new Error('not authorized'));
      jest.mocked(check).mockResolvedValue(RESULTS.BLOCKED);

      await expect(requestPreciseAccess()).resolves.toEqual({ grant: 'none', next: 'settings' });
      expect(check).toHaveBeenCalledWith(WHEN_IN_USE);
    });

    it('fails closed when the request and the read both fail', async () => {
      jest.mocked(requestLocationAccuracy).mockRejectedValue(new Error('no handler'));
      jest.mocked(check).mockResolvedValue(RESULTS.GRANTED);
      jest.mocked(checkLocationAccuracy).mockRejectedValue(new Error('no handler'));

      await expect(requestPreciseAccess()).resolves.toEqual({ grant: 'approximate', next: 'ask' });
    });
  });

  describe('on Android', () => {
    beforeEach(() => onPlatform('android'));

    it("asks through the app's module (FINE and COARSE together), not the library", async () => {
      jest.mocked(requestPreciseLocation).mockResolvedValue({ fine: 'granted', coarse: 'granted' });

      await expect(requestPreciseAccess()).resolves.toEqual(PRECISE);
      expect(requestMultiple).not.toHaveBeenCalled();
      expect(requestLocationAccuracy).not.toHaveBeenCalled();
    });

    it.each([
      ['refused for good', 'blocked', { grant: 'approximate', next: 'settings' }],
      ['refused this time', 'denied', { grant: 'approximate', next: 'ask' }],
    ] as const)('reads an upgrade %s as still approximate', async (_label, fine, expected) => {
      jest.mocked(requestPreciseLocation).mockResolvedValue({ fine, coarse: 'granted' });

      await expect(requestPreciseAccess()).resolves.toEqual(expected);
    });

    it('reads a grant taken away meanwhile as none', async () => {
      jest.mocked(requestPreciseLocation).mockResolvedValue({ fine: 'blocked', coarse: 'blocked' });

      await expect(requestPreciseAccess()).resolves.toEqual({ grant: 'none', next: 'settings' });
    });

    it('falls back to the library when the module cannot ask (an older build)', async () => {
      jest.mocked(requestMultiple).mockResolvedValue(answers(RESULTS.BLOCKED, RESULTS.GRANTED));

      await expect(requestPreciseAccess()).resolves.toEqual({
        grant: 'approximate',
        next: 'settings',
      });
      expect(requestMultiple).toHaveBeenCalledWith([FINE, COARSE]);
    });
  });
});

describe('recheckedNext (a read on return from the settings)', () => {
  it('keeps a known refusal at the settings on Android, where a check reads it as askable', () => {
    onPlatform('android');

    expect(recheckedNext('settings', 'ask')).toBe('settings');
    expect(recheckedNext('settings', 'none')).toBe('none');
    expect(recheckedNext('ask', 'ask')).toBe('ask');
  });

  it('takes the read as it is on iOS, where a check does tell blocked apart', () => {
    onPlatform('ios');

    expect(recheckedNext('settings', 'ask')).toBe('ask');
  });
});
