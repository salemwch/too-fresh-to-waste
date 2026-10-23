/**
 * Choosing a profile photo: the options this screen hands the native picker,
 * and what the person sees for every result it can send back.
 *
 * The native picker (patches/react-native-image-picker@7.2.3.patch) shrinks the
 * photo to these limits on the device. When it cannot - an undecodable file,
 * or no memory left to decode it - it answers `errorCode: 'others'` rather than
 * the full-size original, so that branch is the one a failed resize reaches.
 * Expected copy is read from en.json, so a missing translation cannot pass.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { EditProfileScreen } from '../EditProfileScreen';

import type { ImagePickerResponse } from 'react-native-image-picker';

const mockLaunchImageLibrary = jest.fn();
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: (...args: unknown[]) => mockLaunchImageLibrary(...args),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

// Picker failures are logged; the log is not what this suite checks.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

jest.mock('@/hooks/useUserProfile', () => ({
  useUserProfile: () => ({
    user: { firstName: 'Yassine', lastName: 'Ben Ali', phoneNumber: null, address: undefined },
    avatarUri: null,
    initials: 'YB',
  }),
}));

// Everything below is the save path, not under test here.
jest.mock('@/hooks/redux', () => ({ useAppDispatch: () => jest.fn() }));
jest.mock('@/features/auth/store/authSlice', () => ({
  updateProfileAsync: jest.fn(),
  updateUser: jest.fn(),
}));
jest.mock('@/features/profile/services/userService', () => ({
  userService: { uploadProfileImage: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({ SecureStorage: {} }));
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));
jest.mock('@/navigation/hooks/useFloatingTabBarInset', () => ({
  useFloatingTabBarContentInset: (style: unknown) => style,
}));

const renderScreen = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider>
        <EditProfileScreen
          {...({
            navigation: { goBack: jest.fn(), addListener: jest.fn(() => jest.fn()) },
          } as unknown as React.ComponentProps<typeof EditProfileScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );

/** The picker answers synchronously with `response`. */
const pickerAnswers = (response: ImagePickerResponse) => {
  mockLaunchImageLibrary.mockImplementation(
    (_options: unknown, callback: (r: ImagePickerResponse) => void) => callback(response),
  );
};

const choosePhoto = () => fireEvent.press(screen.getByLabelText(en.profile.a11yChangePhoto));

describe('EditProfileScreen - choosing a photo', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockLaunchImageLibrary.mockReset();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it('asks the native picker for an 800 x 800 photo at quality 0.8, without base64', () => {
    pickerAnswers({ didCancel: true });
    renderScreen();

    choosePhoto();

    expect(mockLaunchImageLibrary).toHaveBeenCalledTimes(1);
    expect(mockLaunchImageLibrary.mock.calls[0]?.[0]).toEqual({
      mediaType: 'photo',
      quality: 0.8,
      maxWidth: 800,
      maxHeight: 800,
      includeBase64: false,
    });
  });

  it.each([
    ['others', 'Could not resize image'],
    ['permission', 'native text'],
    ['camera_unavailable', 'native text'],
  ] as const)(
    'explains a picker failure (%s) in the user language, never the native message',
    (errorCode, errorMessage) => {
      pickerAnswers({ errorCode, errorMessage });
      renderScreen();

      choosePhoto();

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy).toHaveBeenCalledWith(
        en.profile.imagePickerFailedTitle,
        en.profile.imagePickerFailedBody,
      );
      expect(JSON.stringify(alertSpy.mock.calls)).not.toContain(errorMessage);
    },
  );

  it('says nothing when the person cancels', () => {
    pickerAnswers({ didCancel: true });
    renderScreen();

    choosePhoto();

    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('shows the resized photo in the avatar, without an alert', () => {
    const uri = 'file:///cache/rn_image_picker_lib_temp_1.jpg';
    pickerAnswers({
      assets: [
        {
          uri,
          type: 'image/jpeg',
          fileName: 'photo.jpg',
          width: 800,
          height: 600,
          fileSize: 90_000,
        },
      ],
    });
    renderScreen();
    const showing = () =>
      screen.UNSAFE_root.findAll(
        node => (node.props as { source?: { uri?: string } }).source?.uri === uri,
      ).length;
    expect(showing()).toBe(0);

    choosePhoto();

    expect(alertSpy).not.toHaveBeenCalled();
    expect(showing()).toBeGreaterThan(0);
  });
});
