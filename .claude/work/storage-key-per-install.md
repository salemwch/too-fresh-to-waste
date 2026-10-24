---
status: done
scope: mobile
gate: >-
  pnpm --filter @foodwaste/mobile type-check; pnpm --filter @foodwaste/mobile
  test; release AAB upgrade test on BlueStacks (vc97 legacy install, then this
  build over it); adversarial review (.claude/rules/adversarial-review.md)
---

# Storage encryption: one random key per install

## Intent

Every install encrypts its MMKV stores with the same key today:
`STORAGE_ENCRYPTION_KEY`, a build secret compiled into the APK. Anyone who
unpacks one APK holds the key for every user's files. Replace it with a key
generated on the device from a CSPRNG and held in the platform keystore (Android
Keystore / iOS Keychain), and move existing data across without losing it. When
the key cannot be read, the app must enter an explicit recovery state instead of
crashing, discarding data, falling back to plaintext or silently replacing the
key.

## Constraints

Owner decisions (2026-10-23), verbatim in substance:

- Explicit recovery state. Do not block the whole app, do not silently discard
  the offline queue, never fall back to plaintext, never generate a replacement
  key while encrypted stores already exist.
- Retry transient secure-storage failures. Safe unrelated features keep working.
- Cache loss is not the same as losing durable data. Keep the encrypted durable
  store until recovery succeeds or the user explicitly approves a reset.
- AES-256 with a cryptographically secure random 32-byte key, if the pinned MMKV
  supports it. It does: react-native-mmkv 4.3.2, `encryptionType: 'AES-256'`.
- Own spec and own PR. Tests must cover interrupted migration, missing key,
  secure-storage failure, fresh install, upgrade, reinstall, background startup
  and offline-queue recovery.
- No key rotation, data reset or production change without explicit
  authorisation.

Facts checked in the code, not taken from earlier notes:

- Three stores: `app` (offline write queue, language, onboarding flag), `cache`
  (TanStack Query cache), `redux-persist-storage` (profile, location, and the
  once-per-order prompt flags read by `useOncePerOrderFlag`).
- The offline queue holds `FAVORITE_TOGGLE` and `REVIEW_SUBMIT` only. Orders are
  never queued (`services/OfflineWriteQueue.ts` header). The comment in
  `storage/mmkv.ts` that says the queue holds "orders the user actually placed"
  is wrong.
- `utils/mmkvStorage.ts` falls back to **unencrypted AsyncStorage** when
  `createMMKV` throws. That breaks the no-plaintext rule and is removed here.
- `OfflineWriteQueue.write()` swallows a persistence failure, so `enqueue`
  reports success for a write that never reached disk.
- Hermes has no `crypto.getRandomValues`, and nothing installed provides one
  (`orderIdempotency.ts` falls back to `Math.random`).
- MMKV opens an existing file with whatever key it is given and does not check
  it, so the key must be verified before anything is written. Measured on a
  device (table below): a wrong-key open reads 0 keys and writes nothing back,
  but a wrong-key write re-encrypts the file under the wrong key.
- MMKV's `reKey` (`encrypt()`) rewrites the file in place; a crash part way
  leaves a file that matches neither key.
- `index.js` imports `App` statically, and `i18n` reads the language from `app`
  while the module graph loads. Nothing may read a store before the key is in
  hand.
- There is no background JS entry point today (`index.js` registers only the
  root component).
- `allowBackup="false"`: on Android, reinstalling wipes both the Keystore entry
  and the MMKV files. On iOS the Keychain item survives an uninstall and the
  files do not. On some Android 12+ devices `allowBackup="false"` does not stop
  device-to-device transfer
  (https://developer.android.com/guide/topics/data/autobackup#include-exclude-android-12),
  which would carry the files without the Keystore key.
  `data_extraction_rules.xml` now excludes every domain from both cloud backup
  and device transfer.

### MMKV behaviour measured on a device (MMKV 2.4, react-native-mmkv 4.3.2)

A throwaway dev-build probe on BlueStacks (since deleted) established:

| Case                                                   | Result                                                    |
| ------------------------------------------------------ | --------------------------------------------------------- |
| Reopen an id in the same process with another key      | Cached instance returned, still under the FIRST key       |
| Open an encrypted file with the wrong key              | 0 keys, marker absent, `byteSize` unchanged, no writeback |
| Then open it with the right key (next process)         | Data intact                                               |
| Plaintext file opened with a key, or encrypted without | 0 keys, `byteSize` > 0, file intact                       |
| `clearAll` + write on a wrong-key handle               | File valid under the handle's key in the next process     |
| Empty store, and a store after `clearAll`              | `byteSize` 0                                              |
| Delete, then reopen the id with a new key (same proc.) | Works and persists                                        |
| `importAllFrom`                                        | Returns the number of entries copied                      |
| **Delete an open store, then use the old handle**      | **Process crash**: native use-after-free (see below)      |

`HybridMMKV` holds a raw `MMKV*`; deleting the id frees it, and
react-native-mmkv's per-handle AppState listener touches it on the next
foreground. So **no code path deletes an id this process has opened**
(`removeUnopened`): such a file is cleared under its open handle, or left for
the next launch to delete.

## Design

### Stores and key

New store ids `app-v2`, `cache-v2`, `redux-persist-storage-v2`, opened with
`encryptionType: 'AES-256'` and the install key. Each durable store (`app-v2`,
`redux-persist-storage-v2`) carries a marker entry `__tftw.store` = `v2-ready`,
written when the store is complete. The marker is both the key check and the
"migration finished" flag.

The key is 32 bytes: 32 characters drawn from the 64-symbol base64url alphabet,
each taken from one CSPRNG byte (`byte % 64`, unbiased because 256 is a multiple
of 64). That gives 192 bits of entropy. Raw bytes are not possible:
react-native-mmkv takes the key as a JS string and hands MMKV its UTF-8 bytes,
so any byte from 0x80 up would become two bytes and break the 32-byte length.
192 bits is far beyond brute force. Entropy comes from
`react-native-get-random-values` (SecureRandom on Android, SecRandomCopyBytes on
iOS).

The key lives in its own Keychain service, `com.toofreshtowaste.storage-key`,
`ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: readable by a background start
after the first unlock, never synced or migrated to another device.

### Bootstrap (`storage/bootstrap.ts`), run before the app's module graph loads

1. Read the key: one try and three retries (100 / 300 / 900 ms), each attempt
   bounded at 2 s, so a keystore that never answers ends in recovery after about
   9 s instead of a blank screen. "Not found" is an answer and is not retried.
   Still failing → recovery `secure-storage-unavailable`.
2. No usable key (absent or malformed):
   - a v2 durable store exists → recovery `key-missing` / `key-invalid`. No new
     key, nothing written.
   - otherwise (fresh install, upgrade, Android reinstall, a malformed entry
     with nothing under it) → generate, write, read back and compare. Generation
     failing (no CSPRNG) → `store-open-failed`; the write failing →
     `secure-storage-unavailable`. Nothing on disk has been touched.
3. Open each durable v2 store (AES-256, `recover-on-error`). Its marker
   `__tftw.store` is `v2-pending` (copy in progress) or `v2-ready`; either
   proves the key fits. No marker and `byteSize > 0` → recovery `key-mismatch`,
   nothing written. No marker and empty (a crash before the marker, nothing a
   wrong key could destroy) → marked `v2-pending` when its own build-key store
   exists, else `v2-ready`.
4. Migrate (below).
5. Adopt the plaintext `persist:root` an older build left in AsyncStorage when
   MMKV failed (only if the encrypted store has none), then delete the plaintext
   copy. Failures are ignored and retried next launch.
6. Open `cache-v2`. Not `v2-ready` → cleared under the key in hand and marked.
   Will not open at all → in-memory cache; the durable stores stay ready. The
   build-key `cache` file is deleted unopened.
7. Ready.

A recovery state never deletes, rewrites or re-keys a durable file.

### Migration: copy, check, mark, then delete (never re-key in place)

For each durable v2 store not yet `v2-ready` whose build-key store exists:

open the build-key store **read-only** → `clearAll(v2)` → marker `v2-pending` →
`v2.importAllFrom(legacy)` → every legacy key present in v2, else
`migration-failed` → marker `v2-ready`. Once both are ready the build-key files
are deleted, except one this process opened (crash row above). That one is
deleted by the next launch, which finds both copies ready and never opens it
(`diagnostics.legacyPending`). The legacy cache is not copied.

**How a build-key store was written** is not known up front: `app` was plaintext
until 8296891f (2026-07-26). The ways are tried one per launch, since an id
opens once per process: build key (AES-128), then plaintext (plaintext only when
the build has no key). An attempt that opens a file holding data but reads 0
keys did not decode: the attempt number is recorded in the v2 store
(`__tftw.legacy-attempt`, under the pending marker), the launch ends in
`migration-failed`, and the next launch tries the next way. A retry in the same
process does not spend an attempt. With no way left the files are kept and
storage stays in recovery.

Interrupted at any point, the next launch picks up correctly:

| Crash point                            | Next launch sees                  | Does                         |
| -------------------------------------- | --------------------------------- | ---------------------------- |
| after key write, before any v2 store   | key, legacy, no v2                | migrate with the same key    |
| during import / before ready marker    | key, legacy, v2 `v2-pending`      | clear v2, import again       |
| after both ready, before legacy delete | key, legacy, v2 `v2-ready`        | delete legacy only           |
| key generated but write not confirmed  | no key, legacy, no v2             | upgrade path again (new key) |
| fresh install, v2 file before marker   | key, no legacy, empty unmarked v2 | mark it (nothing to protect) |

**Residual risk, accepted:** MMKV's `recover-on-error` repairing a torn write on
a file opened with the wrong key could rewrite it under that key. It needs a
crash mid-write AND a different key on the next launch; the marker check runs
before any app write, so only MMKV's own repair could do it.

### Recovery state (`storageHealth`)

`{ status: 'ready' } | { status: 'recovery', reason }`, published by
`storageRuntime` with diagnostics (cause, migrated, legacyPending) that
`storageTelemetry` reports to Sentry once Sentry is up. Never key material. In
recovery:

- `app` and `redux` are in-memory stores, so the app runs: browsing, search,
  login, checkout (which never used the queue) and settings all work, and
  nothing they write survives a restart. The language falls back to the device
  language for the session.
- The query cache runs in memory.
- The offline queue refuses new items (`enqueue` returns `false`); the favourite
  and review flows tell the user it could not be saved offline. The encrypted
  queue on disk is not touched. (Superseded 2026-10-23: new items are held in
  memory and merged on unlock; see Decisions.)
- A banner says the saved data is locked and offers **Try again** and **Reset
  saved data**. Try again also runs on its own when the app returns to the
  foreground with reason `secure-storage-unavailable`, and a dismissed banner
  comes back on foreground while recovery lasts.
- Neither action restarts the app (RNRestart only recreates the Activity; the JS
  context survives). The new stores are installed in place and the store views
  look them up per call. The session's Redux state then overwrites
  `persist:root`: accepted, it is the user's latest, and profile and location
  are rebuilt from the server and the device. The offline queue is read from
  disk and flushed.
- One operation at a time (`recovery.ts` single-flight): two overlapping opens
  on a keyless device could each write a key. Reset refuses when storage is
  already ready, so a dialog left open across a successful retry cannot delete
  live data.
- **Reset** needs a confirmation dialog that names what is lost, and touches
  nothing unless the keystore answers. With a usable key it clears every v2
  store and marks it ready under that key (the stores may be open in this
  process, and an id reopens under its first key). Without one, nothing was
  opened under a key: every v2 and build-key file is deleted, a malformed entry
  is deleted, and the next open is a fresh install. It is the only path that
  clears a durable store or deletes the key.
- Key missing with v2 stores present stays `key-missing` even when build-key
  files remain: a new key there would orphan the v2 stores. The user resets or
  waits; nothing is guessed.

### What changes for the build secret

`STORAGE_ENCRYPTION_KEY` becomes the **legacy migration key** only: it opens
pre-v2 stores once. It must stay in release builds until every active install
has migrated (expand / contract). A build without it fails only for an
un-migrated install, and only into `migration-failed`, never into a crash or
plaintext. Removing it is a later, separate change.

## Tasks & Acceptance

- [x] `storage/storageKey.ts`: generate (CSPRNG, 32 chars, base64url), read with
      retry, write and verify, delete. Unit tests: format and length,
      determinism under a fixed RNG, not-found vs thrown error, retry then
      success, retry exhausted, write-verify mismatch.
- [x] `storage/bootstrap.ts` state machine with the table above. Tests use a
      fake MMKV that models files, keys and a wrong-key read, plus a fake
      Keychain with fault injection.
- [x] Tests, one per named scenario: fresh install; upgrade (legacy data
      including a queued favourite and review survives intact); Android
      reinstall (nothing on disk, no key); iOS reinstall (key, no files);
      missing key with v2 stores; malformed key; key mismatch; secure storage
      throwing then recovering; secure storage down for good; background start
      before first unlock (locked error, never a new key); each interrupted
      migration row; legacy store that will not open.
- [x] `storage/mmkv.ts` and `utils/mmkvStorage.ts` read stores from the
      bootstrap result. The AsyncStorage plaintext fallback is gone.
- [x] `index.js` awaits the bootstrap, then requires `App`. Dev seeding moves
      behind it.
- [x] `OfflineWriteQueue.enqueue` returns whether the item was persisted;
      `useFavoriteToggle` and `ReviewModal` tell the user when it was not.
- [x] Recovery banner and reset dialog: DESIGN.md tokens, en / fr / ar, RTL,
      a11y labels; loading and error states.
- [x] Device (BlueStacks, Android 9, release AAB vc97 built from this tree,
      bundle checked for the new marker strings): over a fresh vc97 legacy
      install with onboarding done, the upgrade generated a key, landed on Login
      (the `app` store migrated), showed no banner; 5 background / foreground
      cycles over 3 cold starts kept the same pid with 0 crash or ANR lines (the
      use-after-free path), and no keystore error after the first launch. Fresh
      install: key generated, onboarding shown, state kept across a cold
      restart. The device locale is French, so language was not a usable signal;
      a queued favourite needs a signed-in account and was covered by
      `OfflineWriteQueue.recovery.test.ts` and the bootstrap upgrade tests
      instead. Files cannot be listed on the device (no root, `run-as` refused
      on release), so legacy deletion is proven by the tests.
- [x] Gate: mobile type-check, eslint (0 errors), prettier, knip, full mobile
      Jest (215 suites, 3,801 tests, 430 snapshots), `check:lockfile`, 17/17
      mutations caught, four adversarial lenses run as separate agents.

## Decisions

- 2026-10-23 - **Copy to new store ids instead of re-keying in place.** MMKV's
  `reKey` rewrites the file in place, so a crash part way loses the store. A
  copy to new ids keeps the legacy file as the source until the copy is marked
  complete. Cost: brief double disk use during the one-time migration.
- 2026-10-23 - **CSPRNG from `react-native-get-random-values` 2.0.0**, pinned
  exactly. Alternatives: an app-local native module (more native code to keep,
  plus an iOS change that needs a macOS build), react-native-quick-crypto (pulls
  in OpenSSL, far larger APK). 2.0.0 is a TurboModule with `codegenConfig` (the
  new-architecture autolinking requirement) and peer `react-native >= 0.81`.
  Side effect: installing the polyfill makes `orderIdempotency.ts` use
  `getRandomValues` instead of `Math.random`.
- 2026-10-23 - **192-bit key in a 32-byte ASCII string**, not 256 raw bits: the
  JS-to-MMKV string boundary is UTF-8 (see Design).
- 2026-10-23 - **Recovery runs on in-memory stores, not a blocking screen**, per
  the owner's "do not block the entire app".
- 2026-10-23 - **The marker is the key check.** MMKV cannot tell a wrong key
  from a right one. The marker can: a known value written under the key.
- 2026-10-23 - **An empty unmarked durable store is marked, not refused.** The
  exhaustive interrupted-fresh-install test found that a crash between creating
  `app-v2` and writing its marker sent the next launch into `key-mismatch`
  forever. `byteSize === 0` means there is no ciphertext a wrong key could
  destroy. Rejected: deleting and recreating the file (a second write path that
  deletes durable stores outside the reset).
- 2026-10-23 - **The store views protect the marker.** `clearAll` and `remove`
  are called by logout and redux-persist purge; dropping the marker would turn
  the next launch into `key-mismatch`. `storage/mmkv.ts` restores it after
  `clearAll` and refuses `remove` of it.
- 2026-10-23 - **Two marker states, `v2-pending` and `v2-ready`**, replacing the
  single marker. The adversarial review found that "unmarked means copy again"
  let a durable store that had data and a lost marker be cleared and re-imported
  from a stale build-key file. A pending marker is written before the copy, so
  "has data, no marker" now always means the key does not fit.
- 2026-10-23 - **Never delete an id this process opened.** Device-proven
  use-after-free (MMKV facts table). Rejected: closing the handle first
  (react-native-mmkv 4.3.2 exposes no close that also drops its AppState
  listener). Cost: build-key files outlive the migrating launch by one launch.
- 2026-10-23 - **Build-key stores open read-only, one cipher per launch.** `app`
  may still be plaintext on old installs, and a wrong-cipher handle cannot be
  reopened in the same process. Rejected: opening twice under different ids
  (copies the file) or guessing by file header (MMKV's format is not a public
  contract).
- 2026-10-23 - **No app restart after Try again or Reset.** RNRestart only
  recreates the Activity, so a "restart" would not reload JS anyway. Stores are
  swapped in place. Accepted: the session's Redux state overwrites the stored
  `persist:root`.
- 2026-10-23 - **Keystore attempts time out at 2 s.** The app renders nothing
  until storage opens, so an unanswered call was an endless blank screen. Worst
  case is about 9 s, then recovery. The earlier "3 attempts" in this file was
  wrong: it is one try and three retries, four calls.
- 2026-10-23 - **Recovery single-flight, and Reset refuses when ready.**
  Overlapping opens on a keyless device could each write a key; a reset dialog
  left open across a successful retry would delete live data.
- 2026-10-23 - **Data-extraction rules exclude every domain.** Device-to-device
  transfer would move the files without the Keystore key, which is exactly
  `key-missing` on the new phone. Excluding them makes it a fresh install.
- 2026-10-23 - **Telemetry, never key material.** Recovery reason and a
  300-character error description go to Sentry; migration and pending-delete
  outcomes go as info. This is what will show when no un-migrated installs
  remain, the condition for removing `STORAGE_ENCRYPTION_KEY`.
- 2026-10-23 - **Correction: the telemetry above sent nothing on its own.**
  `reportStorageState` went through the Logger, and every Logger call is only a
  Sentry breadcrumb, which reaches Sentry with a later event or never. A device
  that started in recovery, or migrated, and then threw nothing reported
  nothing, so the decision above described what the code did not do. Its suite
  asserted on the mocked Logger, so it passed. Now each outcome is its own
  `Sentry.captureMessage`: a recovery start as an error, tagged and
  fingerprinted by reason (one issue per reason), a migration as info with
  `storage_migrated` and `storage_legacy_pending` tags. A reopen from recovery
  that reaches `ready` reports too, so a migration done by a retry is counted; a
  failed retry reports nothing, as it runs on every foreground. The suite now
  observes the Sentry boundary; 9 of 9 mutants caught.
- 2026-10-23 - **`js_init` now includes the storage open.** The startup metric
  is marked after the keystore read and store opens. Dashboards comparing
  `js_init` across this release will show the shift; it is not a regression in
  module loading.

- 2026-10-23 - **Device: what the release build could not show, shown on a
  debuggable build.** A dev pair (origin/master 9482c2d0, then d784e6e3) on
  BlueStacks against the local mock, files listed from inside the app over JDWP
  (`run-as` is refused on this image). Before the upgrade: `app`, `cache`,
  `redux-persist-storage`, each with `.crc`. First new launch: the three `-v2`
  stores created, legacy `app` and `redux-persist-storage` kept (opened by the
  copy), legacy `cache` gone. Next launch: only the `-v2` stores and their
  `.crc`. Arabic, set on the old build, survived the upgrade. A favourite queued
  on the old build was sent once after the migration and the deletion (see
  `offline-favourite-intent.md`). This supersedes "legacy deletion is proven by
  the tests" in the device task above.
- 2026-10-23 - **The `0xdead0000` crash on the rig is not the legacy deletion.**
  SIGSEGV at `0xdead0000` on `mqt_v_js`, every frame in `libhoudini.so`, dev
  builds only. The address is Houdini's own abort: its fatal routine
  (`0x2f1a40`, 325 callers) writes `'a'` to `0xdead0000`, and the caller in both
  dumps (`#01 0x1db250`) is the dispatch loop failing its check that the guest
  PC lies on a page registered as guest code. So ARM64 code on the JS thread
  jumped to an address Houdini had not registered (`rbx` `0x7816b975e2a0` in one
  dump, 4-byte aligned, user space). Interleaved cold starts with and without
  planted legacy files: deleting 2 of 15, non-deleting 1 of 18, and the
  non-deleting crash logged no `removeStorage` at all. In both dumps with full
  logs, Chromium's native library had just loaded on the native-modules thread
  (WebSocket connect -> `CookieManager`), 110-140 ms before the fault. Sentry
  shows no native crash from any device in 90 days, with native crash capture on
  (the SDK default). Not run: the same count on an origin/master dev build, so
  "pre-existing" is inferred from the mechanism and the non-deleting crash, not
  measured.
- 2026-10-23 - **Reversed: the offline queue no longer refuses items during
  recovery.** Refusing meant an offline tap was lost, and an online tap made
  while locked was undone at unlock by the older intent still on disk. Now the
  queue holds new items in a private in-memory array (never the session store,
  never plaintext) and, once a durable store is installed, merges them with the
  disk queue and writes the result at once: the locked session's version of an
  item replaces the one on disk, everything else is kept. `enqueue` returns
  `'queued' | 'full' | 'not-saved'`. Held items are lost if the app is closed
  before unlock, which the recovery banner already says of everything written in
  recovery. Design and proof: `offline-favourite-intent.md` (Decisions,
  2026-10-23 follow-up).

## Open questions

- Non-blocking: iOS needs `pod install` on macOS for the new native module
  before the next iOS build. No iOS build is in flight.
- Non-blocking: when to remove `STORAGE_ENCRYPTION_KEY` (contract phase). Needs
  install telemetry showing no un-migrated installs remain.
