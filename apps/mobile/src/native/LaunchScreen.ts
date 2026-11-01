import { NativeModules } from 'react-native';

const { LaunchScreen } = NativeModules;

let hidden = false;

/**
 * Lets the Android launch screen go (LaunchScreenModule): called once the
 * navigator has drawn its first screen, so the app icon gives way straight to
 * the app. Idempotent; a no-op on iOS and on a build without the module.
 */
export function hideLaunchScreen(): void {
  if (hidden) return;
  hidden = true;
  (LaunchScreen as { hide?: () => void } | undefined)?.hide?.();
}
