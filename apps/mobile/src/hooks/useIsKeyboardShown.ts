/**
 * Whether the software keyboard is on screen.
 *
 * Shared by the floating tab bar (which hides while typing, the job
 * react-navigation's own bar does with `tabBarHideOnKeyboard`) and the auth
 * screens (which fold their headline away so the form has room).
 *
 * Android never emits the `Will` events; iOS emits both, and `Will` fires in
 * step with the keyboard animation, so whatever reacts does not lag it.
 */

import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export const useIsKeyboardShown = (): boolean => {
  // Start from the real state: a screen opened while the keyboard is already
  // up (focus a field on Login, then tap Sign up) would otherwise wait for the
  // next show event before reacting.
  const [shown, setShown] = useState(() => Keyboard.isVisible());

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, () => setShown(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setShown(false));

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return shown;
};
