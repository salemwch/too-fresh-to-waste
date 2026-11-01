# Device pass (Maestro)

UI flows for the release device pass, run on a real Android phone over USB with
[Maestro](https://docs.maestro.dev) CLI 2.11.0 (pinned in
`.claude/work/tooling-adoption.md`).

```bash
pnpm --filter @foodwaste/mobile test:device                       # every default flow
pnpm --filter @foodwaste/mobile test:device --device 3f9eedc6     # or ANDROID_SERIAL
pnpm --filter @foodwaste/mobile test:device --include-tags locale # one group
maestro --device 3f9eedc6 test apps/mobile/.maestro/arabic-rtl.yaml # one flow, no font change
```

`test:device` (`scripts/device-pass.mjs`) picks the device (`--device`, else
`ANDROID_SERIAL`, else the only attached one), selects flows by their `tags:`,
runs them, and exits non-zero if any fails. Flows tagged `a11y` run in a second
pass with the phone's `font_scale` at the largest value (`--font-scale`, default
1.6, the OPPO's "Extra large"; stock Android stops at 1.3); the previous value
is put back afterwards, also on failure or Ctrl+C.

## It runs against whatever API the installed build points at

The flows drive the installed app as it is. The dev flavour
(`com.toofreshtowaste.app.dev`, every flow's `appId`) on a phone signed in to
production is production: real account, real data. So the flows:

- never `clearState` (that signs the owner out) and launch with
  `permissions: {}` (Maestro otherwise grants every declared permission);
- never type a credential, order, reserve, pay, review, or favourite;
- write only what they put back: the in-app language (back to English in
  `onFlowComplete`) and the phone's Offers channel (back on in
  `onFlowComplete`).

## Tags

| Tag               | Meaning                                                                    | In `test:device` by default |
| ----------------- | -------------------------------------------------------------------------- | --------------------------- |
| `signed-in`       | Needs the phone signed in; leaves it signed in.                            | yes                         |
| `signed-out`      | Needs a signed-out phone (Welcome, Login, sign-up form at 360x800).        | no                          |
| `locale`          | Switches the in-app language and back.                                     | yes                         |
| `a11y`            | Runs at the largest system font scale (set and restored by `test:device`). | yes                         |
| `notifications`   | Notification settings and the Offers channel notice.                       | with `consent-granted`      |
| `oppo`            | Drives OPPO ColorOS 11 Settings screens; selectors read from that phone.   | yes                         |
| `consent-granted` | Needs the account's favourite-back consent already granted (switch on).    | no                          |

`--exclude-tags` replaces the default exclusions (`signed-out,consent-granted`):

```bash
# the notification flow, on an account whose favourite-back switch is on
pnpm --filter @foodwaste/mobile test:device --include-tags notifications --exclude-tags signed-out
# the signed-out flows, on a signed-out phone
pnpm --filter @foodwaste/mobile test:device --include-tags signed-out --exclude-tags none
```

### Why `consent-granted` is separate

The channel-off notice only shows while the favourite-back consent is granted.
An account that never answered is `unknown`, and the app can only move it to
`granted` or `revoked`: nothing puts it back to `unknown`. So the flow does not
answer the consent itself; it asserts the switch is already on and stops there
otherwise.

## Flows

| File                            | Tags                                                    | What it checks                                                                                                                             |
| ------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `arabic-rtl.yaml`               | `locale`, `signed-in`                                   | Arabic through Settings (and its restart), mirrored tab bar, Arabic copy and no raw i18n key on Home, an offer, Orders, Profile, Settings. |
| `largest-text.yaml`             | `a11y`, `signed-in`                                     | The same screens at the largest font: tab bar, Home section titles, an offer card's price, Reserve, the Settings switches.                 |
| `notifications-settings.yaml`   | `notifications`, `signed-in`, `oppo`, `consent-granted` | Favourite-back row; Offers channel off in ColorOS settings shows the notice; the app's "Open phone settings" turns it back on.             |
| `signed-out-welcome-login.yaml` | `signed-out`                                            | Welcome's Skip leads to the Login form.                                                                                                    |
| `signed-out-sign-up-fits.yaml`  | `signed-out`                                            | The sign-up form, password rules and submit fit a 360x800 screen without scrolling.                                                        |

`subflows/` holds the shared steps (launch, open Settings, set the language, the
read-only tour, the ColorOS channel switch); Maestro only runs them from a flow.

Copy is matched as full-string regexes taken from the locale files (each line
names its key). Prefer `id:` (the app's `testID`) where one exists; take text
from `maestro hierarchy` or the MCP `inspect_screen`, never from a screenshot.

## Known issues

- On the OPPO debug build, a cold start while Maestro reads the screen crashed
  the app (SIGSEGV in Fabric's `MountingCoordinator::pullTransaction`, JS
  thread) in about half the runs; the same cold start without Maestro did not.
  `subflows/launch.yaml` therefore resumes a running app (`stopApp: false`).
- The first tap on a tab right after launch is sometimes dropped;
  `subflows/open-settings.yaml` retries it.
- Leave the phone alone while a flow runs. A run on 2026-11-01 met the
  favourite-back consent sheet opened by hand mid-run, then the recent apps
  cleared: the flow pressed Back over the sheet and lost the app. Back on that
  sheet answers it "Not now" on the account, so `subflows/launch.yaml` now stops
  when the sheet is open instead of pressing Back.
