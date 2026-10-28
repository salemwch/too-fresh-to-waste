---
paths:
  - 'apps/mobile/**/*.ts'
  - 'apps/mobile/**/*.tsx'
---

# Mobile Coding Rules

Rules specific to `apps/mobile`. Architecture is documented in project CLAUDE.md
— these are coding-level decisions only.

1. **Tokens in Keychain ONLY** — never Redux, MMKV, or AsyncStorage. MMKV is for
   UI cache only.
2. **No AbortController** on fire-and-forget POST hooks — cleanup aborts the
   in-flight request.
3. **Navigate to OrderDetails** via `CommonActions.reset` with nested
   OrdersStack state — it is NOT in MainStack.
4. **Skeleton loading**: `Animated` + `LinearGradient` shimmer pattern (see
   `SkeletonOfferCard` for reference).
5. **`establishmentId`** in Order can be string OR populated object — always use
   helper functions, never access `.name` directly.
6. **Profile image**: resolve `profileImage > avatar > null`. After upload
   persist to Keychain, not Redux-only.
7. **`exactOptionalPropertyTypes`**: use conditional spread
   `...(val ? { key: val } : {})` instead of `val | undefined`.
8. **pnpm hoisted mode**: `node_modules/` lives at monorepo root. Gradle
   `ext.nodeModulesDir` points there.
9. **New Arch**: every autolinked native module needs `codegenConfig` in its
   `package.json` — modules without it cause CMake errors.
10. **Navigation guard flags** (`isNavigating`, `isLoading`, etc.): React
    Navigation keeps stack screens mounted — a flag set to `true` on navigate
    stays `true` when the user goes back. Always reset guard flags in a
    `navigation.addListener('focus', ...)` listener. Never use a one-shot
    boolean without a focus reset.
11. **Android elevation + circular images**: `elevation` on a view with
    `borderRadius` and `overflow: 'hidden'` renders a rectangular shadow
    outline. Never combine them — use a parent wrapper for shadow or skip
    elevation on circular views.
12. **Never call `Geolocation.getCurrentPosition` directly** — always
    `getCurrentPositionOnce()` from
    `@/services/location/getCurrentPositionOnce`. `PlayServicesLocationManager`
    keeps the single-shot `LocationCallback` in one shared instance field and
    unregisters via that field rather than via `this`, so **any** two
    overlapping single-shot requests — from anywhere in the app — make the
    second delivery call `removeLocationUpdates(null)`. Play Services throws
    `NullPointerException: Listener must not be null` on the main thread and the
    process dies instantly; no JS catch can intercept it. The user sees the app
    vanish and the previous app (the Play Store, on a fresh install) come
    forward, which reads as "it closed itself", not as a crash. Shipped in
    release 70 from two parallel "fast tier / accurate tier" calls inside
    `requestLocationAsync`. `watchPosition` uses a different field and is not
    affected. **Since 2026-10-28 the library patch
    (`patches/@react-native-community__geolocation@3.4.0.patch`) fixes this
    natively**: each request removes itself. Keep the rule anyway - the patch
    lives only as long as 3.4.0 does, and `getCurrentPositionOnce` is also what
    shares one GPS search between callers.
13. **Unpatched, the Play Services path ignores `timeout`** (parsed, never read)
    and a single-shot request that fails or gets no fix stays registered, with
    no cancel. That is why a "try fast, then fall back to accurate" design was
    unsafe in sequence as well as in parallel. The patch stops each request at
    `timeout` (a main-looper Handler and `removeLocationUpdates`; the same
    timer-and-flag idea as the library's own `AndroidLocationManager`, which
    uses `LocationManager` and the caller's looper) and on any failure,
    including a permission revoked mid-request (answered as code 1 instead of
    the library's rethrow inside a Task listener, which killed the process).
    `LocationAvailability` false does not end a single-shot request unless
    location is off for the whole phone (code 2 at once): Google calls it
    "generally a best guess", false while GPS is cold or indoors, and a fix
    often follows, so the library's fail-on-false gave up on fixes that were
    coming. The JS side reads code 2 with `isLocationEnabled()` (the app's
    `LastKnownLocation` module) to say "location is off" rather than "failed".
    Upgrading or dropping the library means re-checking 3.4.0's
    `PlayServicesLocationManager` against the patch first: pnpm refuses an
    unused patch, but not a new version that still has the bug. Not using the
    watch API for one-off fixes: `DriverOrdersListScreen` keeps a watch open
    with `distanceFilter: 100`, and a one-off joining it never gets a fix while
    the driver stands still.
14. **BlueStacks pre-grants runtime location permission at install**, so
    `GrantPermissionsActivity` never launches and any bug behind the permission
    prompt is unreachable. `adb shell pm clear <pkg>` then
    `adb shell pm revoke <pkg> android.permission.ACCESS_FINE_LOCATION` before
    testing first-run location flows. Two earlier investigations concluded "does
    not reproduce" against this rig and wrote fixes against a theory instead.

## Architecture (moved from CLAUDE.md)

**Provider hierarchy** (App.tsx):

```
GestureHandlerRootView → SafeAreaProvider → ReduxProvider → PersistGate (MMKV)
  → QueryProvider (TanStack) → ThemeProvider → RootNavigator → Toast
```

**Navigation** driven by `AuthFlowState` enum in Redux (`store/authSlice`):

| AuthFlowState                | Screen                           |
| ---------------------------- | -------------------------------- |
| `AUTHENTICATED`              | MainStack → BottomTabs           |
| `UNAUTHENTICATED`            | AuthStack → Login                |
| `EMAIL_VERIFICATION_PENDING` | AuthStack → VerifyEmail          |
| `PHONE_VERIFICATION_PENDING` | AuthStack → VerifyPhone          |
| `MFA_REQUIRED`               | AuthStack → MFAVerification      |
| `SESSION_EXPIRED`            | AuthStack → Login (with message) |

**Stack structure:**

```
RootNavigator
├── AuthStack       (Welcome, Login, Register, ForgotPassword, ResetPassword,
│                    VerifyEmail, VerifyPhone, MFAVerification)
└── MainStack       (modal-style screens + BottomTabNavigator)
    └── BottomTabs  (Home, Search, Favorites, Orders, Profile)
        └── OrdersStack → OrdersList → OrderDetails (nested; NOT in MainStack)
```

> **Critical**: `OrderDetails` lives inside `OrdersStack`. Navigate from outside
> via `CommonActions.reset` with nested state.

**State**: Redux Toolkit (auth, location, favorites) + TanStack Query v5 (server
state) + MMKV (persistence) + Keychain (tokens/secrets).

**Feature modules**: Vertical slices under `features/<name>/` (screens,
components, hooks, services, store, types).

**Design system**: Atomic design in `design-system/` — tokens → atoms →
molecules → organisms.

- Shared package changes need a Metro cache reset: `pnpm metro:reset`.
- Edge-to-edge: `edgeToEdgeEnabled=true`; never pass
  `translucent`/`backgroundColor` to `<StatusBar>`.
- iOS builds need macOS with Xcode: ask for explicit confirmation first.
- `src/store/rehydrationOrchestrator.tsx` type-checks clean at HEAD; do not add
  `@ts-expect-error` on its account.
