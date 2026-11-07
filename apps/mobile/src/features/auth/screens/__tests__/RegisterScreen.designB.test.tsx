/**
 * RegisterScreen - design B (DESIGN.md §19-E40).
 *
 * The parts of the redesign that change behaviour, not just looks:
 * - the back button exists only when there is a screen to go back to (the old
 *   header called goBack() on an empty stack after a `replace` from welcome);
 * - the password rules are under the field before typing, and the old pop-up
 *   panel is gone;
 * - an invalid password still never sends a registration.
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Keyboard, Platform } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { RegisterScreen } from '../RegisterScreen';

/** Server switches (useFeatureFlags): all on; a test turns one off. */
const mockFlags = jest
  .requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
    '@/test-utils/fixtures/featureFlags',
  )
  .makeFeatureFlags();
jest.mock('@/hooks/useFeatureFlags', () => ({ useFeatureFlags: () => mockFlags }));

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: { configure: jest.fn(), hasPlayServices: jest.fn(), signIn: jest.fn() },
  statusCodes: {},
  GoogleSigninButton: () => null,
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), addListener: () => () => {} }),
  useFocusEffect: () => undefined,
  useRoute: () => ({ params: {} }),
}));

jest.mock('../../store/authSlice', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../store/authSlice'),
  registerAsync: (data: unknown) => ({ type: 'auth/register', payload: data }),
}));

const mockDispatch = jest.fn((_action: unknown) => ({
  type: 'auth/register/rejected',
  payload: {},
}));
jest.mock('react-redux', () => {
  const useSelector = (selector: (s: unknown) => unknown) =>
    selector({ auth: { user: null, isAuthenticated: false, isLoading: false, error: undefined } });
  const useDispatch = () => mockDispatch;
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useDispatch, useSelector };
});

const makeNavigation = (canGoBack: boolean) => ({
  navigate: jest.fn(),
  replace: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => canGoBack,
});

const renderScreen = (canGoBack = true) => {
  const navigation = makeNavigation(canGoBack);
  const view = render(
    <ThemeProvider defaultTheme='light'>
      <RegisterScreen
        navigation={navigation as never}
        route={{ key: 'Register-1', name: 'Register', params: {} } as never}
      />
    </ThemeProvider>,
  );
  return { view, navigation };
};

beforeEach(() => mockDispatch.mockClear());

describe('RegisterScreen design B', () => {
  it('shows the sign-up headline and title', () => {
    const { view } = renderScreen();

    expect(view.getByText(en.register.title)).toBeTruthy();
    expect(view.getByTestId('register-layout-headline')).toBeTruthy();
  });

  it('offers a back button that goes back when there is a screen to return to', () => {
    const { view, navigation } = renderScreen(true);

    fireEvent.press(view.getByTestId('register-layout-back'));

    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('shows no back button when Register is the first screen (opened by replace)', () => {
    const { view } = renderScreen(false);

    expect(view.queryByTestId('register-layout-back')).toBeNull();
  });

  it('shows the password rules under the field before anything is typed', () => {
    const { view } = renderScreen();

    expect(view.getByTestId('register-password-rules-minLength')).toBeTruthy();
    expect(view.getByText(en.auth.passwordRule.minLength)).toBeTruthy();
  });

  it('no longer renders the pop-up strength panel or a strength word', () => {
    const { view } = renderScreen();
    fireEvent.changeText(view.getByTestId('register-password-input'), 'Fresh2026');

    expect(view.queryByTestId('register-password-strength')).toBeNull();
    expect(view.queryByText('Fair')).toBeNull();
  });

  const fillForm = (view: ReturnType<typeof render>, password: string) => {
    fireEvent.changeText(view.getByTestId('register-firstName-input'), ' Salma ');
    fireEvent.changeText(view.getByTestId('register-email-input'), 'Salma@Example.com');
    fireEvent.changeText(view.getByTestId('register-password-input'), password);
  };
  const submit = async (view: ReturnType<typeof render>) => {
    fireEvent.press(view.getByTestId('register-submit-button'));
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  };
  const sentRegistrations = () =>
    mockDispatch.mock.calls
      .map(([action]) => action as { type: string; payload?: Record<string, unknown> })
      .filter(action => action.type === 'auth/register');

  it('asks for the first name only (no last-name field)', () => {
    const { view } = renderScreen();

    expect(view.getByTestId('register-firstName-input')).toBeTruthy();
    expect(view.queryByTestId('register-lastName-input')).toBeNull();
  });

  it('sends a first-name-only registration with a valid password', async () => {
    const { view } = renderScreen();
    fillForm(view, 'Fresh2026food!');

    await submit(view);

    const sent = sentRegistrations();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload).toEqual({
      email: 'salma@example.com',
      password: 'Fresh2026food!',
      firstName: 'Salma',
      role: 'consumer',
    });
    expect(sent[0]?.payload).not.toHaveProperty('lastName');
  });

  it('does not send a registration when the password breaks a chip rule', async () => {
    // Long enough and every character class: the form schema accepts it. It
    // contains the first name, which only the chip rules (usePasswordRules)
    // refuse - so this is the chip gate, not the length check.
    const { view } = renderScreen();
    fillForm(view, 'Salma2026food!');

    await submit(view);

    expect(sentRegistrations()).toHaveLength(0);
  });

  /*
   * The chips already say which rule is missing, so a rule error is not
   * repeated as red text under the field. Errors no chip covers still are.
   */
  const minMessage = en.validation.passwordMin.replace('{{min}}', '12');

  it('does not repeat a chip rule as red text under the field', async () => {
    const { view } = renderScreen();
    fillForm(view, 'Fresh1!');

    await submit(view);

    expect(view.queryByText(minMessage)).toBeNull();
    expect(view.queryByText(en.validation.passwordUppercase)).toBeNull();
    expect(view.getByText(new RegExp(en.auth.passwordRule.minLength))).toBeTruthy();
    expect(sentRegistrations()).toHaveLength(0);
  });

  it('still says when the password is missing', async () => {
    const { view } = renderScreen();
    fillForm(view, '');

    await submit(view);

    expect(view.getByText(en.validation.passwordRequired)).toBeTruthy();
    expect(sentRegistrations()).toHaveLength(0);
  });

  it('still says when a character is not allowed (no chip covers it)', async () => {
    const { view } = renderScreen();
    fillForm(view, 'Fresh 2026food!');

    await submit(view);

    expect(view.getByText(/^Use only letters, numbers/)).toBeTruthy();
    expect(sentRegistrations()).toHaveLength(0);
  });
});

describe('RegisterScreen design B - keyboard', () => {
  it('folds the headline away while the keyboard is up, and brings it back', () => {
    const handlers: Record<string, (() => void)[]> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      handler: () => void,
    ) => {
      (handlers[event] ??= []).push(handler);
      return { remove: () => undefined };
    }) as unknown as typeof Keyboard.addListener);
    const fire = (event: string) => (handlers[event] ?? []).forEach(handler => handler());
    const show = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hide = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const { view } = renderScreen();
    expect(view.queryByTestId('register-layout-headline')).toBeTruthy();

    act(() => fire(show));
    expect(view.queryByTestId('register-layout-headline')).toBeNull();
    // The back button stays while the headline is folded.
    expect(view.getByTestId('register-layout-back')).toBeTruthy();

    act(() => fire(hide));
    expect(view.queryByTestId('register-layout-headline')).toBeTruthy();
    spy.mockRestore();
  });

  it('starts folded when the keyboard is already up as the screen opens', () => {
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);

    const { view } = renderScreen();

    expect(view.queryByTestId('register-layout-headline')).toBeNull();
    visible.mockRestore();
  });
});

describe('RegisterScreen - server switches', () => {
  const makeFlags = jest.requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
    '@/test-utils/fixtures/featureFlags',
  ).makeFeatureFlags;

  afterEach(() => {
    Object.assign(mockFlags, makeFlags());
  });

  it('offers Google and the email form while everything is on', () => {
    const { view } = renderScreen();

    expect(view.getByText(en.auth.continueWithGoogle)).toBeTruthy();
    expect(view.getByText(en.auth.orWithEmail)).toBeTruthy();
    expect(view.getByTestId('register-submit-button')).toBeTruthy();
    expect(view.queryByTestId('register-paused')).toBeNull();
  });

  it('says sign-up is paused, with no form, and still leads to sign-in (FEATURE_NEW_SIGNUPS)', () => {
    Object.assign(mockFlags, makeFlags({ newSignups: false, googleSignup: false }));
    const { view, navigation } = renderScreen();

    expect(view.getByText(en.register.signupsPaused)).toBeTruthy();
    expect(view.queryByTestId('register-submit-button')).toBeNull();
    expect(view.queryByTestId('register-email-input')).toBeNull();
    expect(view.queryByText(en.auth.continueWithGoogle)).toBeNull();

    fireEvent.press(view.getByText(en.auth.signIn));
    expect(navigation.navigate.mock.calls.length + navigation.replace.mock.calls.length).toBe(1);
  });

  it.each([
    ['Google sign-up', { googleSignup: false }],
    ['Google sign-in', { googleSignIn: false }],
  ])('hides Google and its divider, keeping the email form, when %s is off', (_label, off) => {
    Object.assign(mockFlags, makeFlags(off));
    const { view } = renderScreen();

    expect(view.queryByText(en.auth.continueWithGoogle)).toBeNull();
    expect(view.queryByText(en.auth.orWithEmail)).toBeNull();
    expect(view.getByTestId('register-submit-button')).toBeTruthy();
  });
});
