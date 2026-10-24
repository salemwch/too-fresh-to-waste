/**
 * BiometricAuth - the strings handed to the system biometric prompt.
 *
 * The OS draws that sheet, so no render test ever sees it, and every other
 * suite mocks this class whole. The strings are translated with `i18n.t` at
 * call time: the description key comes from `Platform.select`, the cancel
 * button is `common.cancel`, and the default reason is a parameter default
 * evaluated per call. A key typo, a hardcoded `cancel: 'Cancel'` or an English
 * default reason would each put English (or a key path) in front of a French
 * user at the moment they unlock the app; these assert what the native module
 * receives, in French, with the native module mocked.
 */

import { Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { BiometricAuth } from '../BiometricAuth';

jest.mock('react-native-keychain', () => ({
  BIOMETRY_TYPE: {
    TOUCH_ID: 'TouchID',
    FACE_ID: 'FaceID',
    FINGERPRINT: 'Fingerprint',
    FACE: 'Face',
    IRIS: 'Iris',
    OPTIC_ID: 'OpticID',
  },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: 'BiometryCurrentSet' },
  ACCESSIBLE: { WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 'AccessibleWhenPasscodeSetThisDeviceOnly' },
  getSupportedBiometryType: jest.fn(),
  getGenericPassword: jest.fn(),
  setGenericPassword: jest.fn(),
}));

// Silences the service's info logs; nothing here asserts on them.
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const getSupportedBiometryType = Keychain.getSupportedBiometryType as jest.Mock;
const getGenericPassword = Keychain.getGenericPassword as jest.Mock;
const setGenericPassword = Keychain.setGenericPassword as jest.Mock;

const CREDENTIALS = { username: 'biometric_auth_verification', password: 'biometric_enabled' };

interface Prompt {
  title?: string;
  subtitle?: string;
  description?: string;
  cancel?: string;
}

/** The `authenticationPrompt` of the n-th `getGenericPassword` call. */
const promptOf = (call: number): Prompt => {
  const options: unknown = getGenericPassword.mock.calls[call]?.[0];
  const prompt = (options as { authenticationPrompt?: Prompt } | undefined)?.authenticationPrompt;
  if (prompt === undefined) throw new Error(`call ${call} carried no prompt`);
  return prompt;
};

beforeEach(async () => {
  getSupportedBiometryType.mockResolvedValue('Fingerprint');
  getGenericPassword.mockResolvedValue(CREDENTIALS);
  setGenericPassword.mockResolvedValue(true);
  await i18n.changeLanguage('fr');
});

afterEach(async () => {
  jest.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('BiometricAuth.authenticate prompt, in French', () => {
  it('titles the prompt, gives the default reason and the cancel label in French', async () => {
    const result = await BiometricAuth.authenticate();

    expect(result.success).toBe(true);
    expect(promptOf(0)).toEqual({
      title: fr.biometric.promptTitle,
      subtitle: fr.biometric.defaultReason,
      description: fr.biometric.promptDescriptionIos,
      cancel: fr.common.cancel,
    });
  });

  it('uses the Android description on Android', async () => {
    jest
      .spyOn(Platform, 'select')
      .mockImplementation(spec => (spec as { android?: unknown }).android as never);

    await BiometricAuth.authenticate();

    expect(promptOf(0).description).toBe(fr.biometric.promptDescriptionAndroid);
  });

  it('falls back to the generic description on a platform with neither key', async () => {
    jest.spyOn(Platform, 'select').mockImplementation(() => undefined as never);

    await BiometricAuth.authenticate();

    expect(promptOf(0).description).toBe(fr.biometric.promptDescription);
  });

  it('shows the reason the caller passes instead of the default', async () => {
    await BiometricAuth.authenticate('Confirmez votre commande');

    expect(promptOf(0).subtitle).toBe('Confirmez votre commande');
  });

  it('translates the retry prompt too, after storing the verification key', async () => {
    getGenericPassword.mockResolvedValueOnce(false).mockResolvedValueOnce(CREDENTIALS);

    const result = await BiometricAuth.authenticate();

    expect(result.success).toBe(true);
    expect(setGenericPassword).toHaveBeenCalledTimes(1);
    expect(promptOf(1)).toEqual({
      title: fr.biometric.promptTitle,
      subtitle: fr.biometric.defaultReason,
      cancel: fr.common.cancel,
    });
  });

  it('follows a language switch: the default reason is read per call, not at load', async () => {
    await BiometricAuth.authenticate();
    await i18n.changeLanguage('ar');
    await BiometricAuth.authenticate();

    expect(promptOf(0).subtitle).toBe(fr.biometric.defaultReason);
    expect(promptOf(1).subtitle).toBe(ar.biometric.defaultReason);
    expect(promptOf(1).cancel).toBe(ar.common.cancel);
  });

  it('never opens the prompt on a device without biometrics', async () => {
    getSupportedBiometryType.mockResolvedValue(null);

    const result = await BiometricAuth.authenticate();

    expect(result.success).toBe(false);
    expect(getGenericPassword).not.toHaveBeenCalled();
  });
});
