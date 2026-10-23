/**
 * @format
 * React Native App Entry Point
 *
 * CRITICAL SETUP ORDER:
 * 1. react-native-gesture-handler - MUST BE FIRST (touch event handling)
 * 2. enableScreens() - Native screen optimization (30-50% faster navigation)
 * 3. enableFreeze() - Freeze inactive screens (40% memory reduction)
 *
 * Sources:
 * - https://docs.swmansion.com/react-native-gesture-handler/docs/fundamentals/installation
 * - https://github.com/software-mansion/react-native-screens#setup
 * - https://reactnavigation.org/docs/react-native-screens/
 */

// ============================================================================
// CRITICAL: Gesture Handler MUST Be Imported First
// ============================================================================
// ✅ REQUIRED: Import at the very top (before any other imports)
// Overrides React Native's touch handling system
// Without this, navigation touch events may not fire correctly
// Source: https://docs.swmansion.com/react-native-gesture-handler/docs/fundamentals/installation
import 'react-native-gesture-handler';

import React, { useEffect, useState } from 'react';
import { AppRegistry } from 'react-native';
import { enableFreeze, enableScreens } from 'react-native-screens';

import { startupTelemetry } from './src/services/performance/startupTelemetry';
import { openStorage } from './src/storage/bootstrap';
import { installStorage } from './src/storage/storageRuntime';

enableScreens(true);
enableFreeze(true);

// ============================================================================
// Storage first, then the app
// ============================================================================
// The MMKV stores are encrypted with a key held by the Android Keystore / iOS
// Keychain, which can only be read asynchronously. Modules read the stores
// while they load (i18n's stored language, redux-persist, the query persister),
// so the app's module graph is required only once the stores are open.
// openStorage never rejects: when the key cannot be used it resolves to a
// recovery state and the app runs on in-memory stores. See
// src/storage/bootstrap.ts and .claude/work/storage-key-per-install.md.
const appReady = openStorage().then(opened => {
  installStorage(opened);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const App = require('./src/App').default;
  // The app's JS module graph is ready. Also starts the startup long-task
  // observer. See startupTelemetry.ts. Since storage opens first, js_init now
  // includes the keystore read and the store opens.
  startupTelemetry.markPhase('js_init');
  return App;
});

// ============================================================================
// Development-only session seeding
// ============================================================================
// Reaches the authenticated screens on an emulator without touching auth. See
// src/dev/devSession.ts for the three gates - this cannot run in a release
// build, and it refuses to write anything unless the app is pointed at a mock
// on localhost.
//
// `__DEV__` is a compile-time constant, so the whole block is dead code in a
// release bundle and the module is never evaluated. It stays a literal
// top-level `if (__DEV__)`: Metro folds that away before collecting
// dependencies, which it would not do for a named function's body. It runs
// after storage is open, because the store it seeds reads storage.
//
// The reload is not decoration. Seeding writes to the Keychain asynchronously
// while RootNavigator is already dispatching loadStoredAuthAsync, so the first
// launch would otherwise race and lose. Seeding returns true only on the launch
// that actually wrote something; reloading then lets the app's own restore path
// find the session on a clean pass.
if (__DEV__) {
  appReady.then(
    () => {
      // `require`, not `import`, on purpose: a static import would put this module
      // in the top-level graph of every build including release. Keeping it behind
      // the guard is the isolation, so the rule is disabled here rather than the
      // code changed to satisfy it.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { seedDevSessionIfEnabled } = require('./src/dev/devSession');
      void seedDevSessionIfEnabled().then(({ seeded }) => {
        if (seeded) {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          require('react-native').DevSettings.reload();
        }
      });

      // Seeds a manual location so LocationSelectionModal does not gate the
      // authenticated screens on an emulator with no GPS fix. Dispatches the
      // slice's own setManualLocation once the store has rehydrated - it does not
      // touch permission state, and it leaves an existing location alone.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { seedDevLocationIfEnabled } = require('./src/dev/devLocation');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      seedDevLocationIfEnabled(require('./src/store').store);

      // The driver screens do not read the persisted location: they call
      // Geolocation.watchPosition and gate on its result, so on an emulator with no
      // GPS they never leave "Acquiring GPS signal". This returns one fixed fix so
      // that flow is reachable. Permission handling is deliberately not patched.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { seedDevGeolocationIfEnabled } = require('./src/dev/devGeolocation');
      seedDevGeolocationIfEnabled();
    },
    () => {
      // AppEntryPoint rethrows the load error during render; nothing to seed.
    },
  );
}

// ============================================================================
// App Registration
// ============================================================================
// IMPORTANT: This name must match MainActivity.kt getMainComponentName()
// MainActivity.kt:15 returns "FoodWasteApp"
// Using package.json "name" field (@foodwaste/mobile) causes:
// "Invariant Violation: 'FoodWasteApp' has not been registered"
const appName = 'FoodWasteApp';

function AppEntryPoint() {
  // Renders nothing until storage opens; the window background stays on
  // screen meanwhile. Usually tens of milliseconds. A keystore that never
  // answers bounds it at about 9 s (4 attempts of 2 s plus the retry delays,
  // storage/storageKey.ts), then the app starts in recovery.
  const [App, setApp] = useState(null);
  useEffect(() => {
    let mounted = true;
    appReady.then(
      LoadedApp => {
        if (mounted) setApp(() => LoadedApp);
      },
      error => {
        // A module that throws while the app loads must still crash loudly, as
        // it did when App was a static import. Rethrown from a state updater,
        // it surfaces during render instead of as a blank screen.
        if (mounted) {
          setApp(() => {
            throw error;
          });
        }
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  if (App === null) return null;
  return (
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

AppRegistry.registerComponent(appName, () => AppEntryPoint);
