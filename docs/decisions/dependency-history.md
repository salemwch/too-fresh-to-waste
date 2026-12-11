# Dependency & Vulnerability History

The dated record behind `.claude/rules/dependencies.md` (the policy, loaded when
a manifest, the lockfile or a Dockerfile is touched). Append-only: corrections
are added as new dated entries with the wrong reasoning left visible.

## Bumping for a security advisory

1. **Stay inside the current major.** A security patch is not an upgrade. Take
   the lowest patched version within the major already in use
   (`npm view <pkg>@<major> version`). Majors move on their own schedule.
2. **Transitive packages** go through `pnpm.overrides` in the root
   `package.json`, not by adding a direct dependency.
3. **Split by major when the lines diverge** — e.g. `body-parser@^1` and
   `body-parser@^2` have separate patched versions and need separate entries.
4. **Verify after every bump**: `pnpm audit`, `pnpm type-check`, all three test
   suites, and a `pnpm --filter @foodwaste/web build`. A lockfile change can
   break things no type-checker will catch.

## Cross-major overrides are the dangerous case

If an advisory has no fix inside the current major, the bump is a breaking
change wearing a security hat. Test the consumers, not just the build.

**Worked example — `brace-expansion` (GHSA-mh99-v99m-4gvg):** the advisory's
affected range covers every version below 5.0.8, so pinning the patched 2.x
release does not clear it. v5 is a dual ESM/CJS package that exports a namespace
object, while ESLint 8's bundled `minimatch` calls `expand(...)` as a bare
function — so the override that satisfied the auditor broke linting entirely
(`TypeError: expand is not a function`). Type-check and tests both passed; only
running ESLint caught it.

**Correction (2026-07-26).** The first version of this note claimed "the sole
path is `eslint > minimatch > brace-expansion` — a devDependency that never
ships". That was wrong, and it is the kind of wrong that matters: the
justification for accepting an advisory rested on it. `pnpm why brace-expansion`
run at the **workspace root** shows only dev paths, because the root has no
production dependencies. Run it per app with `-P` and the backend has two:

```
geoip-lite > rimraf 2.7.1 > glob 7.2.3 > minimatch 3.1.5 > brace-expansion
minimatch 10.2.5 > brace-expansion
```

Always check `pnpm why <pkg> -P` **inside each app**, never only at the root.

Current resolution — a version-scoped split rather than one global pin:

```jsonc
"brace-expansion@^5":          "^5.0.8",  // anything already on v5
"minimatch@^10>brace-expansion": "^5.0.8", // v10 uses the namespace API
"minimatch@^3>brace-expansion":  "^2.1.2"  // v3 calls expand() as a function
```

This patches the backend's direct `minimatch 10` production path and leaves
`^2.1.2` only where minimatch 3.x requires it.

**Second correction (2026-07-28).** The note above was still incomplete: it
audited the backend and stopped. `pnpm why brace-expansion -P` in
**apps/mobile** shows two more paths through `react-native 0.81`, which no one
had looked at. The rule says to check every app; that means every app, not "the
app the alert mentioned".

The `geoip-lite` path is now **gone**, and it was fixable rather than acceptable
— `geoip-lite@2` dropped `rimraf` entirely (deps are chalk, iconv-lite,
ip-address, lazy, yauzl). Upgrading 1.4.10 → 2.0.3 removed 179 packages and with
them the last production path to `minimatch 3`. Its only API surface here is
`lookup(ip)`, unchanged; `engines` requires Node ≥ 24 and the repo is on 24.x.
The now-dead `geoip-lite>ip-address` override was removed with it, since v2
already requires `^10.2.0`.

Current residual exposure, verified per app with `-P`:

- **backend production — clean.** Only
  `minimatch 10.2.5 > brace-expansion 5.0.8`.
- **web production — clean.** `@sentry/nextjs > glob 13 > minimatch 10 > 5.0.8`.
- `eslint 8 > minimatch 3` — devDependency, never ships.
- `react-native 0.81 > @react-native/codegen > glob 7 > minimatch 3` and
  `… > chromium-edge-launcher > rimraf 3 > glob 7 > minimatch 3` — listed as
  production deps of `react-native`, but they are **build-time** tooling
  (codegen, Metro). They do not enter the JS bundle shipped in the APK. Not
  fixable from here: it needs a react-native release that drops glob 7.

So nothing that runs in production is affected any more, and the remaining paths
take no attacker-controlled brace patterns — they glob hardcoded build paths.
Still recorded in `pnpm.auditConfig.ignoreGhsas`, now on much narrower grounds.

**Correction (2026-10-26).** "This patches the backend's direct `minimatch 10`
production path" above is no longer true: the backend's direct `minimatch`
dependency went with the RabbitMQ transport (4e6e7ca2). The
`minimatch@^10>brace-expansion` override still applies: `minimatch 10.2.6` stays
in the lockfile through `glob 13` (under `@sentry/bundler-plugin-core`,
`@nestjs/cli` and `react-email`), `@stryker-mutator/core` and
`@typescript-eslint/typescript-estree`. Only the reason the line gives is stale,
not the override.

**The audit gate itself was broken.** CI ran
`pnpm audit --audit-level=high --recursive` and `security:check` ran
`pnpm audit --recursive`; pnpm 10 has no `--recursive` flag for `audit`, so both
exited 1 with "Unknown option" instead of auditing anything. A gate that always
fails is a gate nobody reads. Fixed — plain `pnpm audit` at the root already
covers every workspace package through the shared lockfile.

## Accepting an advisory

Never leave one silently unfixed. Add it to `pnpm.auditConfig.ignoreGhsas` so
`pnpm audit` reports it as explicitly ignored, and record here **why**: which
paths are affected, whether it ships to users, and what the fix would break.
Re-check when the blocking constraint changes (e.g. the ESLint 9 migration
should let `brace-expansion` move to v5 everywhere — revisit then).

**"It's dev-only" is a claim, not an assumption.** Prove it with
`pnpm why <pkg> -P` inside every app before writing it down. A root-level check
proves nothing: the workspace root has no production dependencies, so every path
it can show you is a dev path.

**Prefer a scoped override to a blanket accept.** If one consumer blocks the
patched version, pin the old version _for that consumer_ and take the fix
everywhere else, rather than leaving the whole tree on the vulnerable release.
pnpm supports `parent>child`, `pkg@range`, and `parent@range>child` selectors.

## A `parent>child` selector only covers the majors you name (2026-08-03)

`brace-expansion` GHSA-rgw5-rvv9-x895 (a different advisory from the
`GHSA-mh99-v99m-4gvg` above) needed `>=5.0.9` on the v5 line and `>=2.1.4` on
v2. The overrides in place named two consumers:

```jsonc
"minimatch@^3>brace-expansion":  "^2.1.2",
"minimatch@^10>brace-expansion": "^5.0.8"
```

Bumping just those two left `brace-expansion@2.1.2` in the tree, because
`minimatch@5.1.9`, `minimatch@8.0.7` and `minimatch@9.0.9` are also in there and
no selector named them. `pnpm why` on the app looked clean — it showed the
patched copies — while the vulnerable one sat under majors nobody had thought to
enumerate.

**Prefer a version-scoped selector (`pkg@range`) over `parent>child` when the
fix applies to every consumer of a major.** `brace-expansion@^2` covers 3, 5, 8,
9 and anything added later; `parent>child` silently covers only what you list.
Reach for `parent>child` when one specific consumer needs holding back, which is
what it is for. Grep the lockfile to confirm:

```bash
grep -oE "brace-expansion@[0-9]+\.[0-9]+\.[0-9]+" pnpm-lock.yaml | sort -u
```

Resolved in the same pass, all patch-level inside their existing majors:
`socket.io-parser >=4.2.7` (production, via `socket.io`), `ip-address >=10.3.1`
(production, via `geoip-lite`), `fast-uri >=4.1.2` (dev, via `commitlint`).
`pnpm audit` is clean, so `ignoreGhsas` still lists only `GHSA-mh99-v99m-4gvg`.

**These bumps were safe for the reason the earlier one was not.** The override
that broke ESLint crossed a major (v2 → v5, where v5 exports a namespace object
and minimatch 3 calls `expand()` as a function). Everything here stays inside
the major it was already on, so no API surface moves. That distinction is the
thing to check before deciding how much verification a bump needs — not the
severity label.

## Never

- Floating `latest`.
- Bumping a major to silence an auditor without testing the consumers.
- Resolving a `pnpm-lock.yaml` merge conflict by taking either side. Regenerate
  it from the merged manifests — a stale branch's lockfile will quietly revert
  security bumps that landed on master. Then run `pnpm check:lockfile`: a
  resolution that matches neither manifest fails `--frozen-lockfile` on CI and
  Vercel while passing every local type-check and test, because those read
  `node_modules`, never the lockfile.
- Editing any `package.json` without regenerating the lockfile in the same
  commit (`pnpm fix:lockfile && git add pnpm-lock.yaml`). See "A manifest edit
  is not done until the lockfile is regenerated" in CLAUDE.md.
- Passing `--no-frozen-lockfile` to make a failing deploy install. It ships a
  tree that differs from the committed lockfile.

## `image-size` has no patched version at all (2026-08-11)

Dependabot raised six high alerts; four were patch-level bumps inside their
existing majors and were taken as such — `js-yaml` 3.15.0 → `^3.15.1` and 4.3.0
→ `^4.3.1` (both already had version-scoped overrides pinned at exactly the
vulnerable release), and a new `nanoid@^3` → `^3.3.17`, which also collapsed two
copies (3.3.12 and 3.3.16) into one 3.3.18.

`image-size` is different: `pnpm audit` reports `Patched versions <0.0.0` for
GHSA-5p2g-fcmc-qvqq and GHSA-w3rx-r6r6-pgpr, i.e. **no released version fixes
it**. There is nothing to bump to, so the only options are accepting it or
removing the dependency — and it is not ours to remove.

Verified per app with `-P`, as the rule above demands rather than assuming:

- **web production — not present.** No path.
- **backend production — not present.** No path.
- **mobile — one path**, via `react-native 0.81`, its
  `@react-native/community-cli-plugin`, then `metro-config` and `metro`.
  Build-time tooling, exactly like the `minimatch 3` paths recorded above: Metro
  bundles the app, it does not ship inside the APK, and it reads image
  dimensions from files in the repo rather than from attacker-controlled input.

Recorded in `pnpm.auditConfig.ignoreGhsas`. Re-check when React Native ships a
Metro release that drops or replaces `image-size` — that is the only thing that
can clear it, and no override can.

## The patched version can be the breaking one (2026-09-02)

`decode-uri-component` GHSA-vcc3-ghjq-m6fr: vulnerable `<=0.4.2`, patched
`>=0.5.0`. Accepted, in `pnpm.auditConfig.ignoreGhsas`. The reasoning matters
more than the entry, because the fix looked clean by every gate this repo runs.

**Where it is.** Verified per app with `-P`, not at the root:

- **mobile production**, one path:
  `@react-navigation/native > @react-navigation/core > query-string 7.1.3 > decode-uri-component 0.2.2`
- **backend production**: no path. **web production**: no path.

So it is reachable, and reachable on attacker-supplied input: React Navigation
parses every deep link through it. A hostile `foodwaste://` or universal link
with a pathological percent-encoded query can pin the JS thread.

**Why it is accepted rather than fixed.** The impact ceiling is a hang in the
app's own process, on a link the user chose to open. No server component parses
these, nothing is disclosed, and nothing crosses a trust boundary that was not
already crossed by opening the link. That is worth less than the alternative.

**Why the override does not work.** 0.5.0 and 0.4.1 are ESM-only: their exports
map declares a single `default` condition, so there is no CJS build. But
`query-string@7.1.3` is CommonJS and does

```js
const decodeComponent = require('decode-uri-component');
```

Under 0.5.0 that binds the module namespace object, not the function, so
`decodeComponent(...)` throws `TypeError: decodeComponent is not a function` on
**every deep link carrying a query param**. In this app that is password reset
and email verification: the two flows that arrive by email and cannot be reached
any other way.

**This is the part to remember.** The override passed everything:
`pnpm install`, all three type-checks, the web production build, the release
AAB, and 2,500+ tests across backend, web and mobile. Metro bundled it happily
and the sourcemap confirmed the 0.5.0 source was embedded. Bundling is not
running: no existing test ever parsed a deep-link path, so no existing test
could execute the decoder.
`apps/mobile/src/navigation/__tests__/linking.test.ts` was written for this, and
9 of its 12 cases fail on 0.5.0 and pass on 0.2.2. Keep it. It is the only thing
standing between this override and a silently broken password reset.

**Re-check when** any of these changes, and re-run that suite as the gate:

- `@react-navigation/core` drops `query-string`, or moves to a major that
  imports the decoder rather than requiring it (7.21.1 still requires it)
- `query-string` ships a release whose CJS build interops with an ESM decoder
- `decode-uri-component` backports the fix to a CJS line

Do not raise it by bumping `query-string` alone: React Navigation pins the major
it expects, and the failure mode here is silent at build time.

## An override can hide a vulnerable pin in an app manifest (2026-09-21)

`pnpm audit` was clean. Dependabot reported three open alerts. Both were right,
and the gap between them is the thing to remember.

The alerts pointed at **`package.json`**, not `pnpm-lock.yaml`:

```
sharp  apps/mobile/package.json              "sharp": "0.35.3"    advisory: <0.35.4
joi    apps/food-waste-backend/package.json  "joi":   "17.13.4"   advisory: <17.13.6
```

Both were exact pins on vulnerable versions. The root `pnpm.overrides` forced
the installed tree to `sharp@0.35.4` and `joi@18.2.8`, so nothing vulnerable was
ever running - which is exactly why `pnpm audit` said nothing. **It reads the
resolved tree. Dependabot reads the declaration.**

That divergence is not cosmetic:

- Remove or narrow the override and the vulnerable version comes straight back,
  silently, with no gate failing.
- Anyone installing that workspace on its own gets the vulnerable version - the
  override lives in the _root_ manifest.
- The manifest is what a reader believes. A file saying `"joi": "17.13.4"` next
  to a tree running 18.2.8 means nobody can trust either.

**So when an advisory is cleared by an override, update the app manifest too.**
The override is for holding a _transitive_ dependency in place; it is not a
substitute for the direct dependency being declared correctly.

The fix here changed no resolved version at all - `git diff pnpm-lock.yaml` was
empty after regenerating, because the overrides had been producing those
versions all along. The manifests simply started telling the truth.

**Check both, because they answer different questions:**

```bash
pnpm audit                      # what is installed
grep -n '"<pkg>"' apps/*/package.json   # what is declared
```

Two further notes from the same pass:

- **Dependabot's `scope` field is not reliable.** It labelled `sharp` as
  `development`, but `pnpm why sharp -P` shows it is a production dependency of
  the backend directly and of web through `next`. Had it still been vulnerable,
  it would have shipped. Trust `pnpm why -P` per app, as the rest of this file
  already insists.
- **`joi` 17 -> 18 crossed a major and was still safe to take**, because the
  tree had been resolving to 18.x under the override for some time and the suite
  had been passing against it. The API surface in `config/env.validation.ts` is
  `string/number/boolean/object/when/ref/valid/ required/optional/exist`,
  unchanged across that major, and `config/__tests__/env-validation-*.spec.ts`
  calls `envValidationSchema.validate(...)` directly - 15 assertions that
  actually execute the schema rather than merely importing it.

## `image-size` cleared by a Metro patch, not by an override (2026-09-26)

The 2026-08-11 entry above accepted GHSA-5p2g-fcmc-qvqq and GHSA-w3rx-r6r6-pgpr
because no fixed `image-size` existed. `2.0.3` has since shipped, and Dependabot
re-raised both. The fix was **not** to take it.

**Why an override to 2.x would have broken the app.** Metro 0.83.4
(`metro/src/Assets.js`) calls `imageSize(assetInfo.files[0])` with a **file path
string**. v2 `imageSize(input)` only accepts a `Uint8Array` (file reading moved
to `image-size/fromFile`), so every image asset in the bundle would fail to
resolve. The same trap as `brace-expansion` and `decode-uri-component`: it would
install cleanly and fail only when Metro ran.

**The actual fix.** `metro@0.83.8` dropped `image-size` entirely (its own
`lib/imageSize` reads dimensions). 0.83.8 is inside the range React Native 0.81
declares (`@react-native/community-cli-plugin` -> `metro ^0.83.1`), so this is a
patch inside the line already in use, not a major. `pnpm update` could not do it
(it moves direct dependencies only, and left `metro` at 0.83.4 next to a
`metro-cache` 0.83.8), so the family is pinned together with version-scoped
overrides, one per package, all `"<pkg>@^0.83": "^0.83.8"`. They must move as
one: `metro` pins its `metro-*` siblings exactly, and a mixed family loads two
copies of `metro-config`.

Verified: all 14 `metro*` packages at 0.83.8 and no `image-size` in the
lockfile; the only other resolved changes are Metro's own `ob1`, `hermes-*`
0.33.3 -> 0.35.0, and `queue` removed. `pnpm audit` lists only the accepted
GHSA-vcc3-ghjq-m6fr, so the two `image-size` entries were removed from
`ignoreGhsas`. A release `react-native bundle --platform android` registered all
20 image assets with real dimensions; mobile type-check and 157 suites / 2,593
tests / 430 snapshots pass (including `linking.test.ts`).

**Remove these overrides when** React Native moves to a Metro line that already
ships without `image-size` (0.84+ does); leaving `metro@^0.83` selectors behind
then does nothing, but they would hold a future 0.83 back.

## The 45-alert sweep, and two advisories nothing can bump (2026-10-06)

45 Dependabot alerts on `master` came down to 16 packages; all but two fixed
inside the major already in use. The work record is
`.claude/work/dependabot-alerts-2026-10.md`. Two things are worth keeping.

**A dependency nothing runs is removed, not bumped.** `nodemailer` carried 10 of
the alerts, and none of its 5 advisories has a fix on the 9 line (9.1.1 is the
last 9.x), so the bump would have crossed a major. Reading the consumer settled
it: the backend only does `import type Mail from 'nodemailer/lib/mailer'` for
`Mail.Attachment`, which `@types/nodemailer` supplies, and email goes out
through axios to an HTTP API. Nothing loads `nodemailer` at runtime, so it left
`dependencies` along with its `">=9.1.1 <10.0.0"` override. Read the consumer
before deciding how much verification a bump needs - here it decided that no
bump was needed at all.

**Open-ended overrides were bounded.** `">=x"` values (`multer`, `engine.io`,
`ip-address`, `fast-uri`, `@grpc/grpc-js`) are now `"^x"`: the 2026-09-09
nodemailer jump to 10.0.1 came from exactly that shape.

**`braces` GHSA-vfj7-8cjw-p6xm: accepted, no patched release exists**
(`Patched versions <0.0.0`). It is not one of the 45 and predates this change
(`braces@3.0.3` is identical on `master`). Verified per app with `-P`:

- **backend production - not present.** Dev only, via `@types/jest`.
- **web** - `tailwindcss 3.4 > chokidar | fast-glob | micromatch > braces`.
  Tailwind runs at build time to emit CSS; it is not in the Next.js server or
  browser bundle.
- **mobile** -
  `react-native 0.87 > @react-native/community-cli-plugin > @react-native-community/cli > fast-glob > micromatch > braces`.
  Build-time tooling, like the `minimatch 3` paths above; it never enters the
  APK.

Every path expands glob patterns written in this repo, never attacker input.
Recorded in `pnpm.auditConfig.ignoreGhsas`. Re-check when a fixed `braces`
ships, or when Tailwind 4 / a React Native CLI release drops `micromatch 4`.

## Nine more the day after, and a cross-major override proven by output (2026-10-06)

The scan triggered by merging the 45-alert sweep raised 9 new alerts (2
critical). None came from that change - all 9 packages resolved identically
before and after it; six advisories were published on 2026-10-05/06 and three in
September. Fixed inside their majors: `proxy-addr ^2.0.8` (critical, backend
production through Express), `shell-quote ^1.11.0` (critical, mobile build-time
via the RN CLI), `compression ^1.8.2`, `joi ^18.2.9`, `sharp ^0.35.5` (direct
deps, manifests updated as well as overrides), `source-map-js ^1.2.2` (backend
production through `sanitize-html > postcss`), `smol-toml ^1.9.0`.

**`postcss-selector-parser` crossed a major, and was proven by output.** Its
advisory (`<7.1.6`) has no fix on v6 (6.1.4 is the last), and the only copy is
Tailwind 3.4's. The override `"postcss-selector-parser@^6": "^7.1.6"` was
accepted only after building the web app before and after and comparing the
emitted CSS: 3 of 4 files byte-identical, and every difference in the fourth was
a Google Fonts `@font-face` `unicode-range` plus the source-map name - because
the second build had its `.next` (and `next/font` cache) deleted and fetched
fresh font CSS. Every Tailwind-generated rule was identical. When comparing
build output, keep the `.next/cache` or diff rule by rule; a deleted font cache
changes bytes that have nothing to do with the change under test.

**`sprintf-js` GHSA-hp3w-g68c-fv3c: accepted, no patched release.** Only path:
web, `gray-matter > js-yaml 3 > argparse 1 > sprintf-js`. In that js-yaml copy
only `bin/js-yaml.js` (the CLI) requires `argparse`; `index.js` and `lib/` never
do, so `sprintf-js` is never loaded by the app. Backend and mobile production:
not present (`pnpm why -P`). Recorded in `ignoreGhsas`.

## `decode-uri-component` resolved by React Navigation itself (2026-10-07)

The 2026-09-02 entry above accepted GHSA-vcc3-ghjq-m6fr and named the trigger to
re-check: `@react-navigation/core` dropping `query-string`. That happened - core
7.23.0 replaced it with its own `queryString.js` (react-navigation 370b51308),
and the Dependabot "react-native-core" group moved the app to
`@react-navigation/native` 7.5.0 / core 7.23.0. `query-string` and
`decode-uri-component` are now absent from the lockfile, so the entry left
`ignoreGhsas`.

**The re-check was done the way the entry asked.** `linking.test.ts` is the
gate, and all 12 existing cases pass on the new parser, which keeps the
semantics they assert (`+` as space, repeated keys as arrays, a bare key as
`null`, `decodeURIComponent` per value). It decodes malformed input with a
bounded UTF-8 pattern instead of retrying, and a 13th case now pins the
advisory's real failure mode, a hang rather than a throw: about 100 KB of
truncated escapes must parse in under a second.

**That case was checked against the old decoder, not assumed.**
`decode-uri-component` 0.2.2 took 56.7 s for 500 malformed escapes and 340.8 s
for 1,000 (super-linear). The test uses 16,000, which the new parser handles
within its 1 s bound, so a regression to anything like the old behaviour fails
it.

## Next.js 16.3.8 and handlebars 4.7.10, found by the first GitLab gate (2026-10-11)

`pnpm audit --audit-level=high` had been failing on master unseen, because the
only job that ran it was on the locked GitHub Actions. It reported two critical
handlebars advisories (GHSA-8r5x-fm3f-whwj, GHSA-p8wg-vrv2-v86f) and one high
Next.js SSRF in image optimization (GHSA-cjq9-62q9-8jv4).

Both fixes stay inside the major in use. `handlebars` has no production path in
any app (`pnpm why handlebars -P` is empty in backend, web, mobile and shared;
the one path is `ts-jest`), so the existing global override moved from `^4.7.9`
to `^4.7.10`. `next` and `eslint-config-next` moved together from 16.3.6 to
16.3.8, which is a security-only release (one high, five medium, one low
advisory); 16.3.7 between them is a single turbo-tasks bug fix. The lockfile
changed in exactly 13 packages (12 in the Next family, plus handlebars) and
nothing else.

Verified: audit at high is clean (13 advisories down to 4, the high one and a
moderate already in `ignoreGhsas`), `pnpm type-check`, backend `check:ts` and
`test:ci`, web lint, tests and production build (289 static pages), mobile tests
and snapshots, `pnpm check:lockfile`.

## The rest of the open-ended overrides, bounded at the resolved major (2026-10-12)

**Correction to the 2026-10-06 entry.** It says the `">=x"` overrides were
bounded; five were. Fourteen were still open (`@babel/core` already had an upper
bound). All fourteen are now `"^x"`.

**`^` of the security floor was wrong for two of them.** An open override does
not hold the floor: it resolves the newest version, and two had already crossed
majors. `react-email>glob` (`>=10.5.0`) resolved 13.0.6, and `uuid` (`>=11.1.1`)
resolved 14.0.0 for the whole tree. `^10.5.0` and `^11.1.1` would have
downgraded both across a major. The rule: bound at the **resolved** major,
`^floor` only when the floor is already on it. Here that gave `^13.0.6` and
`^14.0.0`. For `0.x` packages (`esbuild`, `react-email>esbuild`,
`websocket-driver`) a caret holds the **minor** (`^0.28.1` is `<0.29.0`), which
semver treats as the breaking position below 1.0: a consumer that later needs
`esbuild ^0.29` is held back until the override moves with it.

**Now enforced.** `scripts/check-manifest-overrides.mjs` (run by
`check:manifests` in CI and by `check:lockfile`) fails on any open-ended
override range (`>=x`, `>x`, `*`, `latest`) and on `--passWithNoTests` in a
`test:ci` script.

**Proven by output, not by reading.** After `pnpm fix:lockfile`, the resolved
package set (2,436 entries) and the whole `snapshots:` section are identical to
`HEAD`. The lockfile diff is the 14 override strings plus three places that echo
them (the backend's `uuid` specifier and two `@opentelemetry/core` lines).
`check:lockfile` and `check:manifests` pass.

**Found, not fixed here:** the backend declares `"uuid": "14.0.2"` while the
override installs 14.0.0. That is the 2026-09-21 manifest/override divergence in
the opposite direction, which `check:manifests` does not catch (it only reports
manifests the override must raise). A plain-name override replaces the
workspace's own specifier (the lockfile records the backend's `uuid` specifier
as the override value), so editing the backend manifest alone changes nothing.
Fix it on its own: move the override to `"uuid": "^14.0.2"`, regenerate the
lockfile, run the backend tests.

## `uuid` declared and installed now agree (2026-10-12)

Closes the "Found, not fixed here" note in the entry above. The override is now
`"uuid": "^14.0.3"` and the backend declares `"uuid": "14.0.3"`; the lockfile
resolves 14.0.3 everywhere, and the diff is the `uuid` entries alone (the
resolved set is still 2,436 packages). Not a security bump: 14.0.2 fixed v1/v7
generation bugs and 14.0.3 is a CI-only release (uuid CHANGELOG); the backend
uses only `v4`, which neither touched. The floor is the version that resolves,
not the one the manifest happened to name, because `^14.0.2` resolved 14.0.3 and
would have recreated the same divergence one patch higher. Verified:
`check:lockfile`, `pnpm audit --audit-level=high` (unchanged: only accepted
advisories), backend unit suite (168 suites, 2,761 tests).

## `prebuild-install` patched for Node 24's `fs.R_OK` deprecation (2026-10-16)

Every install printed `[DEP0176] DeprecationWarning: fs.R_OK is deprecated` from
`@mongodb-js/zstd`'s install script (Vercel build log, Render image build,
local). The call is in `prebuild-install/download.js` (three
`fs.access(..., fs.R_OK | fs.W_OK)`). 7.1.3 is the last release and
`@mongodb-js/zstd` 7.0.0 still depends on it, so neither a bump nor an override
can fix it.

`patches/prebuild-install@7.1.3.patch` swaps in `fs.constants.R_OK` /
`fs.constants.W_OK`, the same values, so behaviour is unchanged. Verified: the
install script prints DEP0176 unpatched and nothing patched, and a zstd
compress/decompress round trip still works.

Two things found on the way:

- **A filtered install does not help here.** Vercel's monorepo guide suggests
  `pnpm install --filter web...`, but with `node-linker=hoisted` it still
  installed 2,425 of 2,436 packages, zstd included.
- **Adding a patch rewrites peer contexts in the lockfile.** `pnpm fix:lockfile`
  re-resolved and dropped the optional `ts-node` peer from the jest family's
  snapshot keys (374 lines). The output was byte-identical in a clean
  `git archive` copy and the resolved `name@version` set (2,424) was unchanged,
  so it is pnpm's deterministic result for the new config, not drift.

**Remove the patch when** `@mongodb-js/zstd` drops `prebuild-install`, or the
backend no longer needs zstd compression (`app.module.ts` `compressors`).

## The backend declared Express 4 while Nest ran Express 5 (2026-10-17)

`apps/food-waste-backend/package.json` said `"express": "^4.19.2"` (4.22.1
installed at the root), but `@nestjs/platform-express` 11 carries its own
`express` 5.2.1, and that is the server that runs. `@types/express` was already
`^5`. Two Expresses in the tree, and the manifest named the one nothing loaded.

**"Unused at runtime" did not mean "not a dependency".** Removing the line
failed `import/no-extraneous-dependencies` in 24 files: the code imports
`Request` / `Response` from `'express'`, and `main.ts` calls Express itself
through `getHttpAdapter().getInstance().set('trust proxy', ...)`. So the line
was corrected to `"express": "^5.2.1"`, the version that resolves, not dropped.
One Express remains (5.2.1); Express 4 and the 10 packages only it used left the
lockfile; `express-rate-limit` 7.5.1 (`peer express >= 4.11`) now resolves
against 5.2.1.

**The `express>path-to-regexp` override died with it.** It held Express 4's
`path-to-regexp` 0.1.x. Express 5 reaches `path-to-regexp` through `router`,
never directly, so the selector matched nothing and was removed. The
`@nestjs/*>path-to-regexp` ones stay.

**Installing hit a pnpm bug, not a lock.** `pnpm install --frozen-lockfile`
failed with `ENOENT: scandir node_modules\express_tmp_*\node_modules` every
time, with Metro stopped. It is the hoisted linker's known Windows failure when
replacing a package in place (pnpm/pnpm#6534). Deleting only
`node_modules/express` and reinstalling fixed it; wiping `node_modules` or the
lockfile, as the issue thread suggests, is not needed.

Verified: `check:lockfile`, backend `check:ts`, lint (0 errors), format, unit
suite (201 suites, 3,339 tests). `check:docs` fails on 32 module READMEs that
predate this and that the change does not touch.

## follow-redirects, launch-editor, sanitize-html (2026-10-21)

The `security` job failed PR #149 on advisories published after the branch was
cut, none caused by it. All three patched inside the major already in use:
`follow-redirects@^1` -> `^1.16.1` (GHSA-q3jh-wrc6-jgq8, GHSA-8r9p-f939-6h3c;
backend production through axios), `launch-editor` -> `^2.14.2`
(GHSA-587h-7wmj-h5pm and two moderates; mobile build-time, React Native CLI),
and the backend's direct `sanitize-html` 2.17.7 -> 2.18.0 (three advisories,
manifest pin, no override needed: the only other copy is `@types`). The resolved
set changed in those three plus sanitize-html's own dependencies (`launder`
1.7.2, `is-plain-object` 5.1.0, new `dayjs`). Verified:
`pnpm audit --audit-level=high` (only the two accepted advisories),
`check:lockfile`, backend sanitization suites. Supersedes Dependabot #147/#148.

## Gradle 9.7+ and kotlin-stdlib 2.4 are ignored until React Native moves to Kotlin 2.4 (2026-10-22)

Dependabot #146 (the `gradle-minor-and-patch` group) passed CI, which does not
build Android. Built locally (`assembleDevDebug`), it failed before compiling
any app code:

```
kotlin-stdlib-2.4.10.jar ... The binary version of its metadata is 2.4.0, expected version is 2.2.0.
ReactSettingsExtension.kt ... the compiler version 2.2.0 can read versions up to 2.3.0.
```

React Native 0.87's Gradle plugin (`@react-native/gradle-plugin`
`libs.versions.toml`, `kotlin = "2.2.0"`) and the app (`kotlinVersion` 2.2.0 in
`android/build.gradle`) compile with Kotlin 2.2.0, which reads metadata up to
2.3. The Gradle compatibility table
(https://docs.gradle.org/9.8.1/userguide/compatibility.html) puts the first
Kotlin 2.4 embed at **Gradle 9.7.0** (9.6 embeds 2.3.21), and the group's
`kotlin-stdlib` force to 2.4.21 ships 2.4 metadata into the app's compile too.

So `.github/dependabot.yml` ignores `gradle-wrapper >= 9.7.0` and
`org.jetbrains.kotlin:kotlin-stdlib* >= 2.4.0`. The rest of that group (netty,
play-services, core-ktx, uiautomator, google-services) comes back without them.
Build any Gradle update locally before merging it: no CI job will.

The same pass ignored **Node majors for the API image** (Dependabot #145, node
24 -> 26 alpine): Node moves with `engines` (`24.x` in the root and every app),
`.nvmrc` and CI's `NODE_VERSION` together, never with the image alone.

**Remove the Gradle and Kotlin ignores when** React Native's Gradle plugin moves
to Kotlin 2.4 or later; check its `libs.versions.toml` after each RN upgrade.

## Next.js 16.4.1, react-email's Next 15.5.28, sanitize-html 2.18.1 (2026-10-22)

The `security` job failed #151, a config-only PR, on advisories published after
the morning's run: GHSA-2464-fhr4-w9xw (critical) and GHSA-p3m5-59mp-jv5r (high)
in `next` (`>=16.0.0 <=16.4.0`, and `<=15.5.27` on the 15 line), and
GHSA-c9rx-x947-fp3h (moderate) in `sanitize-html` 2.18.0.

All inside the majors in use. `next` and `eslint-config-next` moved together,
16.3.8 -> 16.4.1, the lowest patched release (a minor bump, so verified as a
behaviour change, not assumed safe). The 15.x copy belongs only to `react-email`
(dev preview server, no production path), held by the existing
`"react-email>next"` override, now `15.5.28`. The backend's direct
`sanitize-html` pin moved 2.18.0 -> 2.18.1. The resolved set changed in the Next
family, `eslint-config-next` and `sanitize-html` only.

Verified: `pnpm audit --audit-level=high` (only the two accepted advisories),
`check:lockfile`, web type-check, lint (0 errors), tests (3,006) and production
build (295 pages), backend sanitization suites (77 tests).

## Node 24.22.1 moves everywhere at once, and a check holds it there (2026-10-23)

Dependabot #152 bumped only the API image, `node:24.11.1-alpine` to
`24.22.0-alpine`. Taken alone it would have had CI test on 24.11.1 while
production ran 24.22.0, which is the drift the 2026-10-22 entry above warns
about. 24.22.1 (2026-10-21) is a security release after 24.22.0, so the lowest
patched release is that one, not the PR's.

`.nvmrc`, CI `NODE_VERSION`, the three `FROM` lines (pinned to the multi-arch
index digest
`sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53`) and
CLAUDE.md now all say 24.22.1. `check-manifest-overrides.mjs` gained check 5:
CI's `NODE_VERSION` and every `FROM node:<x>` in an app Dockerfile must equal
`.nvmrc`, so a Dockerfile-only bump now fails `check:lockfile` and CI instead of
shipping.

Verified locally (CI minutes exhausted): the runner image builds, rebuilds the
argon2 and zstd native addons and boots against the local replica set and Redis
(liveness and readiness 200, zstd round trip and argon2 hash inside the
container). The backend unit suite passes on 24.22.1 (222 suites, 3,630 tests),
and the script tests pass with the four new cases.

## body-parser, multer, undici, fast-uri, zod 4 inside their majors; zod 3 accepted (2026-10-25)

The `security` job would fail `fix/review-durability-followups` on advisories
published after the branch was cut, none caused by it: GHSA-27r3-jxmh-p828
(`body-parser` `>=2.0.0 <2.4.0`, high), GHSA-q7qp-rjg7-q26m (`multer`
`>=2.0.0 <2.5.0`, high), GHSA-xjj6-f33q-929c and GHSA-4qv8-2p9j-2685 (`undici`
`<6.29.1`), four `fast-uri` `<4.2.3` (moderate / low), and GHSA-mrhx-c7xc-m3w5
(`zod` `<4.6.6`, high).

Fixed inside the majors in use, all transitive, through overrides:

- `body-parser@^2` `^2.3.0` -> `^2.4.0` (backend production, via `express`).
  2.4.0 also decodes `Content-Encoding: zstd` request bodies (it answered 415
  before); the same `limit` applies to the decoded body.
- `multer` `^2.4.0` -> `^2.5.0` (backend production, via
  `@nestjs/platform-express`, which pins `2.4.0` exactly: the override is what
  moves it). Other changes in 2.5.0: a field value exactly at `fieldSize` is
  accepted; a failed upload is not added to the abort cleanup list.
- `undici@^6` `^6.29.1` (new; mobile build time only,
  `@sentry/react-native > @sentry/cli`, the source-map upload; never in the
  APK).
- `fast-uri` `^4.1.5` -> `^4.2.3` (root dev only, `@commitlint/cli > ajv`).
- `zod@^4` `^4.6.6` (new; resolves 4.6.7): `knip` and
  `eslint-plugin-react-hooks`, dev tooling. The selector leaves the zod 3 copies
  alone.

The resolved set changed in exactly those five packages (lockfile compared by
name and version). No manifest declares any of them directly.

**`zod` 3 GHSA-mrhx-c7xc-m3w5: accepted, no patched 3.x exists** (3.25.76,
2025-07, is the last). The advisory is memory exhaustion: a very large array
given to a `z.array()` with no `.max()` collects one issue per failing element.
Paths, per app with `pnpm why zod -P`:

- **web** - its own `zod 3.24.4`, parsing only in the browser: the admin drivers
  form and the careers application form (values the viewer typed), and the
  merchant orders socket events (sent by our API). A huge input exhausts only
  the sender's own tab.
- **backend, web, mobile** - `@foodwaste/shared > zod 3.25.76`. The shared
  schemas are built at import but nothing parses with them outside one backend
  test (`pickup-code-validation.spec.ts`); the backend validates requests with
  `class-validator`, never zod.

No server parses untrusted input with zod 3, so the attack has no reachable
path. Recorded in `ignoreGhsas`. The ignore is by GHSA, so it would also hide
the advisory on a zod 4 below 4.6.6: the `zod@^4` override above is what keeps
that copy patched. **Re-check** when any server code (backend, a Next.js route
handler, server action or middleware) starts parsing with zod, and remove the
entry when the zod 4 migration lands. Owner decision 2026-10-25: accept now,
migrate web and `packages/shared` to zod 4 in its own PR (it crosses a major,
and `packages/shared` is bundled into the Hermes app, so it needs a device
check).

Verified: `pnpm audit --audit-level=high` (only the accepted advisories),
`check:lockfile`, knip and web lint run on zod 4.6.7 (knip found one real unused
export, fixed), the backend multipart and HTTP real-MongoDB suites (270 tests).

**`@babel/core` 7 and 8 side by side (2026-10-25).** Stryker's instrumenter
(`@stryker-mutator/instrumenter`) needs `@babel/core ~8.0.0`; everything else
here (Jest via `babel-jest`, Metro, React Native's preset) needs 7. The first
override, `"@babel/core": ">=7.29.6 <8.0.0"`, forced 7 onto the instrumenter,
whose Babel 8 printer then failed on any `interface X extends Y` (Stryker could
not instrument `offers.service.ts`). The next one, `"@babel/core@^7"`, freed the
instrumenter but let its 8.0.9 become the peer for importers with no range of
their own, and mobile's Jest `globalSetup` broke ("Starting from Babel 8.0.0,
the 'loadPartialConfig' function expects a callback"). Final shape:

- `"@babel/core": ">=7.29.6 <8.0.0"` again, for every importer;
- `"@stryker-mutator/instrumenter>@babel/core": "~8.0.9"`, the one exception;
- a root devDependency `@babel/core ^7.29.6`, so pnpm resolves an unconstrained
  peer to 7. Nothing imports it; knip's root workspace ignores it, with this
  entry as the reason.

Rejected: a peer on the shared Jest config (backend and web then drew Babel 8);
a devDependency on the Jest config package (same). Verified: the lockfile is the
same on two regenerations, mobile and web Jest pass, Stryker instruments
`offers.service.ts`, `check:lockfile` and knip green.

## zod 4.6.7 in web and `packages/shared`; GHSA-mrhx-c7xc-m3w5 no longer accepted (2026-10-25)

Dependabot opened three zod 3 -> 4 bumps (root, `apps/web`, `packages/shared`)
and every Vercel preview for them failed at install: the root `postinstall` runs
`build:deps`, and `packages/shared` used APIs zod 4 removed. Production was
never affected (master kept zod 3). One commit replaces the three PRs.

Both manifests pin `zod` `4.6.7` exactly, the version the `zod@^4` override
already resolved, so the lockfile now holds a single zod. The code moved off
what zod 4 removed ([changelog](https://zod.dev/v4/changelog)):

- `z.string().ip()` -> `z.union([z.ipv4(), z.ipv6()])` (three consent schemas in
  `user.schemas.ts`);
- `z.record(value)` -> `z.record(z.string(), value)` (`order.schemas.ts`);
- `errorMap` -> `error` on the careers form's `z.enum` and `z.literal`. The
  careers form test fails when the option is removed (2 tests), so the
  translated keys are covered.

The `zod@^4` override stays: it is the floor that keeps any zod 4 at a patched
version. GHSA-mrhx-c7xc-m3w5 is removed from `ignoreGhsas`;
`scripts/ci/deps-audit.sh` reports no known vulnerabilities without it.

Verified: frozen install and `build:deps`, `pnpm type-check` (all apps), backend
`check:ts` and the shared-schema `pickup-code-validation` spec (69), shared 904,
web 3308 and mobile 5170 tests, `check:lockfile`, and the Vercel production
build of the commit. **Not yet verified: a Hermes device run.** The shared
schemas are built when the app imports `@foodwaste/shared`, and Jest runs them
on Node, not Hermes. The mobile app ships only through a release build, so the
next one smoke-tests sign-in and registration on a device before upload.

## react-native-screens 4.28.0 for a Fabric SIGSEGV on cold launch (2026-11-01)

**Why.** The owner's OPPO CPH1937 (Android 11, dev flavor) wrote four tombstones
on 2026-11-01 (10:36, 10:43, 11:10, 11:18), each a `SIGSEGV` (`SEGV_MAPERR`,
null pointer dereference) on `mqt_v_js` inside
`facebook::react::MountingCoordinator::pullTransaction`, reached from
`UIManager::completeSurface` on a cold launch. `pullTransaction` consults the
mounting override delegate react-native-screens registers,
`RNSScreenRemovalListener`. In 4.27.0 `NativeProxy::nativeAddMutationsListener`
can run twice at once (from `ScreensModule.initialize()` and `onHostResume()`),
and the listener captured `this` by raw pointer, so a delegate could outlive the
`NativeProxy` it called into. Upstream fixed it in
[#4413](https://github.com/software-mansion/react-native-screens/pull/4413)
(merged 2026-08-13), shipped in 4.28.0; issue
[#4654](https://github.com/software-mansion/react-native-screens/issues/4654)
reports the same signature; the maintainer closed it on 2026-09-21 as answered
by #4413.

**Evidence.** Read from the published tarballs (`npm pack` of 4.27.0 and
4.28.0), not from the changelog: 4.28.0's `android/src/main/cpp/NativeProxy.cpp`
replaces the per-proxy `screenRemovalListener_` with one process-lifetime
listener (a function-local static, initialised thread-safely), swaps its
callback under `installMutex_` with an ownership token, captures a copy of the
global ref instead of `this`, and clears the callback in `invalidateNative()`.
The tombstones are kept in the session scratchpad, not the repo.

**Version.** `4.28.0` exact, published 2026-09-14, 48 days old: past the 7-day
Dependabot cooldown. Release notes and the tarball diff: no JavaScript change
(`src/` and `lib/` are identical), so no Jest snapshot can move. Native changes
besides #4413: Android Tabs (gamma) fixes we do not use (our tabs are JS
`@react-navigation/bottom-tabs`); Stack v4 #4571 (preloaded and dismissed
fragments when popping opaque to translucent; we have no translucent
presentation, `modal` only); #4519 (the `SwipeRefreshLayout` transition filler
is appended instead of inserted, which touches screens with a `RefreshControl`
during a native-stack transition); iOS window-traits orientation lookup and a
removed unused status-bar-height method. Nothing touches `statusBarStyle`,
`headerConfig.ts`, StatusBarProtection or edge-to-edge.

**Rejected.** 4.30.1: three minors more change than the fix needs, and published
2026-10-28, inside the cooldown. Backporting #4413 onto 4.27.0 with a pnpm
patch: a native C++ patch we would have to regenerate on every bump, for a fix
an upstream release already carries. No pnpm patch on react-native-screens
existed, so none had to be dropped.

**Lockfile.** The only resolved version that changes is react-native-screens.
Re-resolution also rewrote peer contexts with no version change: Jest's optional
`ts-node` peer and webpack's `@swc/core` peer are no longer recorded on some
importers, and the backend's `ts-jest` / `babel-jest` now take `@babel/core`
7.29.7 as their peer instead of 8.0.9, which is what the 2026-10-25 Babel entry
above intended (the Babel 8 copies of the optional syntax plugins go away).
Windows hit the hoisted-linker `_tmp_` ENOENT (pnpm#6534) on exactly those
packages; each folder was deleted and the install rerun, per the rule.

Verified: `check:lockfile`, mobile `type-check`, mobile Jest (344 suites, 6748
tests, 458 snapshots unchanged), `check:release-bundle` (5.45 MB, 2512 modules),
`pnpm knip`, `test:perf` (5 scenarios, no render count up). **Not yet verified:
a device run.** The fix is native, so the installed dev APK still runs 4.27.0
until it is rebuilt (`assembleDevDebug`); then cold-launch the OPPO repeatedly
and confirm no new `SYSTEM_TOMBSTONE` in `dumpsys dropbox`, and pull to refresh
during a stack transition on one list screen (#4519).

## androidx core-splashscreen 1.2.0 for the Android launch screen (2026-11-01)

**Why.** Cold start showed a blank window, then a full-screen spinner while the
app read its session. The owner's rule (2026-11-01): no spinner on any wait.
`androidx.core:core-splashscreen` is Google's backport of the Android 12
SplashScreen API to API 23+: the system draws the app icon on the app background
from the first frame, and `setKeepOnScreenCondition` holds it until the
navigator has drawn its first screen (`LaunchScreenModule.hide()`, with an 8 s
cap so a JS failure cannot keep it up). Source:
https://developer.android.com/develop/ui/views/launch/splash-screen

**Version.** 1.2.0, stable, released 2025-11-05: far past the 7-day cooldown.
Pinned exactly in `android/app/build.gradle`; the chain (gradle, manifest theme,
`Theme.App.Starting`, `installSplashScreen()` before `super.onCreate`, the
package registration, the JS module name) is held by
`src/native/__tests__/androidLaunchScreen.test.ts`.

**Rejected.** `react-native-bootsplash`: a third-party native module and asset
generator for what the platform library already does. A `windowBackground`
drawable alone: it cannot be held, so the blank gap before the first screen
stays. iOS is unchanged (native iOS work needs explicit confirmation and a macOS
runner); there the in-app `LaunchView` covers the gap.

Verified: `./gradlew :app:compileDevDebugKotlin` (BUILD SUCCESSFUL), mobile
`type-check`, the chain test. **Not yet verified: a device run** (cold launch on
the OPPO, the icon giving way straight to the first screen).

## joi 18.3.1 inside its major, in place of Dependabot #164 (2026-11-01)

**Why.** 18.3.0 and 18.3.1 reject `__proto__` as a messages language and as a
renamed key, and split `email({ multiple })` input in linear time. No advisory
yet; the fixes are the kind that become one. The one consumer is the backend's
`config/env.validation.ts` (boot-time env schema); mobile resolves it only
through its build tooling.

**How.** Dependabot's branch was cut from an older master and its lockfile
rewrote 561 lines, so it was not merged as is: the backend declaration and the
root `joi` override moved to `^18.3.1` on top of master, and `pnpm fix:lockfile`
changed 16 lockfile lines, all joi.

**Not in this change.** `pnpm audit --audit-level=high` still reports, from
master: `follow-redirects` 1.16.0-1.16.1 under the backend's `axios`
(GHSA-mrwp-f3q8-3g9p, patched in 1.16.2, ships at runtime), and `simple-git` < 4
under mobile's `reassure` (GHSA-v5rq-49vh-5v5c, GHSA-x6jw-m9v5-85vh,
GHSA-g4wm-2vf7-vfgr, GHSA-858h-whjf-mvg5; dev tooling, the fix crosses a major).
Each needs its own change.

## follow-redirects 1.16.2 and reassure 1.6.1 (simple-git 4) (2026-11-01)

The two advisories left open by the joi entry above.

**follow-redirects.** GHSA-mrwp-f3q8-3g9p, patched in 1.16.2. It ships at
runtime: axios depends on it in the backend, web and mobile (axios 1.21.0 still
asks for `^1.16.0`, so bumping axios would not move it). The existing root
override `follow-redirects@^1` moved from `^1.16.1` to `^1.16.2`, a patch inside
the major. No app declares follow-redirects, so there is no manifest to fix.

**simple-git.** GHSA-v5rq-49vh-5v5c, GHSA-x6jw-m9v5-85vh, GHSA-g4wm-2vf7-vfgr,
GHSA-858h-whjf-mvg5, fixed only in simple-git 4. Its one consumer is
`@callstack/reassure-cli` (mobile dev tooling, `pnpm why simple-git -P` finds it
in no app's production tree), which uses it for two calls: the branch and the
commit hash recorded with a perf run. reassure 1.6.1 (a patch of our exact pin)
moves its CLI to `simple-git ^4.0.2`, so the major move is reassure's own, not
an override of ours. Cross-major, so proved by running the consumer:
`getGitBranch()` and `getGitCommitHash()` from the installed reassure-cli
returned this branch and HEAD on simple-git 4.0.2, and an OfferCard perf test
ran through reassure-measure 1.6.1.

`pnpm audit --audit-level=high` exits 0 after both (1 low, 11 moderate remain).
The install hit the Windows `_tmp_` ENOENT on reassure-measure; the Never rule's
fix (delete that package's folder, reinstall) cleared it.

## qs 6.16.1, seroval 1.6.11, glob 13.0.7; glob 9 / 10 and deepmerge accepted (2026-11-07)

The five open Dependabot alerts on master (#298-#303).

**qs.** GHSA-6pq8-jhm2-2vcw (`stringify` with `arrayFormat: 'comma'` throws on
an element with a non-callable own `toString`), patched in 6.16.1. It ships at
runtime: Express 5 and body-parser 2 in the backend. The root override `qs`
moved from `^6.16.0` to `^6.16.1`, inside the major; the lockfile resolves
6.17.1. No app declares qs.

**seroval.** GHSA-f86p-h4j2-7qgj (typed array constructor name) and
GHSA-9wx9-5pv9-3349 (`<` in a RegExp source), both fixed by 1.6.11. Its one
consumer is solid-js 1.9.16 (`~1.6.8`) under web's
`@tanstack/react-query-devtools`. New override `seroval@^1` -> `~1.6.11`
(resolves 1.6.12). A tilde, not a caret: `^1.6.11` resolved 1.7.10, outside the
`~1.6.8` solid-js declares for seroval and for its paired `seroval-plugins`
(still 1.6.8), so the pair would have split across minors.

**glob 13.** GHSA-3g3m-2fjr-6pw4 (an aborted async walk keeps reading
directories). The advisory names 14.0.2 as the first fix; 13.0.7 (published
2026-11-06, `v13-legacy` tag) is the same fix backported. Checked by diffing the
13.0.6 and 13.0.7 tarballs: only `walker.js` (each abort branch now
`return cb()`), its maps and minified bundles, and the `publishConfig` tag
changed. Consumers: `@sentry/bundler-plugin-core` (web build) and
`@sentry/bundler-plugins` (mobile build). New override `glob@^13` -> `^13.0.7`;
`react-email>glob` moved from `^13.0.6` to `^13.0.7` with it.

**glob 9 and 10 accepted.** Same GHSA, no fix inside either major. glob 9.3.5 is
`babel-plugin-module-resolver` 5.0.3 (the latest; mobile Babel config). It calls
`glob.default.hasMagic` and `glob.default.sync` only, with no signal, so the
abort path cannot run. Forcing glob 13 on it was rejected: glob 13 has no
`default` export, so `_glob.default.hasMagic` would throw inside every mobile
build and test. glob 10.5.0 is `rimraf` 5 (the `clean` scripts), which calls
glob only for `--glob`, never passed here. Re-check when module-resolver
publishes a release on glob >= 13.0.7, or if a `clean` script gains `--glob`.

**deepmerge accepted.** GHSA-gcqx-w48m-w2h4 (prototype poisoning in
`mergeObject`), no patched version exists. Backend: `@react-email/render` ->
`html-to-text`, which merges conversion options only, and only for
`render(..., { plainText: true })`; no backend `render` call passes it, so it
never runs, and its options would be ours, not request data. Mobile:
`@react-native-community/cli` and `@svgr/plugin-svgo`, build tooling merging
config files. Re-check if a backend email starts rendering plain text, or when
deepmerge publishes a fix.

Both accepted GHSAs went into `pnpm.auditConfig.ignoreGhsas`, and their
Dependabot alerts are dismissed with a pointer to this entry once this merges.
Ignoring GHSA-3g3m-2fjr-6pw4 also hides it for glob 13; the `glob@^13` override
is what keeps 13 at the fixed 13.0.7.

`pnpm audit --audit-level=high` exits 0 after this (1 low and 6 moderate, 2 of
them the ignored ones above). Not in this change: minimatch GHSA-g3hv-75wg-m249
(moderate), which predates it and is not among these Dependabot alerts.

## minimatch 8 / 9 / 10 accepted: GHSA-g3hv-75wg-m249 has no fix inside a major (2026-11-07)

GHSA-g3hv-75wg-m249 (moderate): a crafted glob pattern with repeated `**/../`
grows `globParts` in `firstPhasePreProcess()` and then costs quadratic time in
the second phase, at `optimizationLevel >= 2` (glob's default). It needs the
attacker to supply the pattern. Vulnerable `>=7.0.0 <11.0.1`; the only fix is
minimatch 11 (published 2026-10-27, adds a new dependency,
`@isaacs/nonrecursive-glob-match`), used today only by glob 14 (same day).

Resolved here, by `pnpm why minimatch -P` in each app:

- **backend production: none.** minimatch 9.0.9 is `rimraf` 5 -> glob 10 (the
  `clean` scripts, dev), which globs only for `--glob`, never passed.
- **web production: build time only.** minimatch 10.2.6 is `@sentry/nextjs` ->
  `@sentry/bundler-plugin-core` / `@sentry/webpack-plugin` -> glob 13, run by
  `next build` to find source maps. The patterns are Sentry's defaults and our
  `next.config` options.
- **mobile production: build time only.** minimatch 10.2.6 is
  `@sentry/react-native` -> `@sentry/bundler-plugins` -> glob 13 (release
  bundle), same pattern source. minimatch 8.0.7 is
  `babel-plugin-module-resolver` 5.0.3 -> glob 9, matching the aliases in our
  Babel config.
- **lint: dev only.** minimatch 10.2.6 is `@typescript-eslint/typescript-estree`
  8.x, matching the project globs in our ESLint config.

No path feeds a request, a stored value or a user's input into a glob pattern,
so the amplification cannot be triggered from outside. Fixing it now means
forcing minimatch 11 (and glob 14) under consumers declaring `^8`, `^9`, `^10`
or glob `^9` / `^13`: a cross-major override on releases ten days old, against
`.claude/rules/dependencies.md` ("stay inside the current major"). None of the
consumers has moved: the latest `@sentry/bundler-plugin-core` (5.3.0), glob
13.0.7 (2026-11-06), `typescript-estree` 8.72.1 and module-resolver 5.0.3 all
still resolve minimatch 10 or older.

Added to `pnpm.auditConfig.ignoreGhsas`. Re-check when any of `@sentry/nextjs`,
`@sentry/react-native`, `@typescript-eslint/*`, `babel-plugin-module-resolver`
or `rimraf` releases on minimatch >= 11.0.1 (take it inside its major then), if
a minimatch 10.x backport appears, or the day any code passes outside input to
glob or minimatch.

## speakeasy 2.0.0 replaced by otpauth 9.5.2 (2026-11-10)

**Why.** `speakeasy` (two-step TOTP in the backend) had its last release in
January 2017 and pulled `base32.js` 0.0.1; it also accepted codes two 30-second
steps either side of now, wider than RFC 6238 section 5.2 recommends. The choice
between `otpauth` and `otplib`, with their npm and GitHub figures, is ADR 0005.

**How.** `otpauth` pinned exactly at 9.5.2 (2026-09-03; 9.6.0 of 2026-11-02 is
under the two-week minimum). `speakeasy` and `@types/speakeasy` removed from the
backend manifest; `pnpm fix:lockfile` removed `speakeasy`, `@types/speakeasy`
and `base32.js` and added `otpauth` with its declared `@noble/hashes` 2.4.0
(ESM-only, required only by otpauth's browser builds: the Node CommonJS build
loads `node:crypto` alone, checked in the published tarball).
`pnpm why otpauth -P`: the backend only. Stored secrets carry over unchanged
(`auth/services/__tests__/mfa-totp.spec.ts`).

`pnpm audit --audit-level=high` exits 0 after it (1 low, 6 moderate, 3 of them
already accepted).

## mongoose 8.24.7 inside its major (2026-11-11)

**Why.** `pnpm audit` (CI `security`, run 43026123099) failed on five mongoose
advisories, all for `>=8.0.0` below a patch of the 8.24 line:
GHSA-pcrw-h46h-c93h (critical, fixed in 8.24.3), GHSA-gg4r-jv3p-qx3c and
GHSA-8332-j7wj-wjw4 (high: inherited properties walked when hydrating, setting
and merging), and GHSA-wr5m-5jph-8m96 and GHSA-6972-9mcm-vhwj (moderate), all
fixed in 8.24.7. The backend loads mongoose at runtime on every request
(`pnpm why mongoose -P`: the backend only).

**How.** The backend manifest `^8.24.1` becomes exactly `8.24.7` (a caret took
8.24.8 of 2026-11-02, under the two-week minimum), the lowest version fixing all
five (2026-10-23). Besides mongoose only `mquery` moves (5.0.0 to 5.0.1). It
keeps the MongoDB driver at `~6.20.0` (6.20.0 resolved before and after), so the
driver does not move. Proven by the backend unit suites and the full
real-replica-set `test:db:local`. Left as it was: the low `fast-xml-parser`
advisory (GHSA-474x-hrwr-fgx4, via `firebase-admin` > `@google-cloud/storage`),
under the audit level.

## Next.js 16.4.5 and react-email's Next 15.5.29 (2026-11-23)

**Why.** `pnpm audit` listed seven moderate advisories in `next` 16.4.1, all
fixed in 16.4.5: GHSA-7qx7-33qx-rqx2 (SVG rejection bypass in image
optimization), GHSA-f3mh-rxg3-f5g2 (HttpOnly cookie exposed through an internal
header on Edge routes), GHSA-pc58-hwjq-p385 (cross-client response injection
when forwarding fetched responses, self-hosted), and four `use cache` / Cache
Components leaks (GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-rhh4-g77r-r9qj,
GHSA-vvgp-ww4w-46vf). The web app does not enable `cacheComponents` or
`use cache`, so those four do not reach it today. Of the other three, two are in
paths it runs: `next/image` optimization, and `src/middleware.ts`, which still
runs on the Edge runtime and handles the session cookies. The forwarding one
concerns self-hosted apps; production is on Vercel. The production build of PR
#205 stopped once on them. The 15 line (`react-email` preview server, no
production path) carried three of them, fixed in 15.5.29.

**How.** `next` and `eslint-config-next` move together 16.4.1 -> 16.4.5, the
lowest patched release (2026-11-03, past the two-week minimum; 16.4.6 of
2026-11-09 is not), inside the 16.4 minor. The `"react-email>next"` override
moves 15.5.28 -> 15.5.29. The resolved set changed in the Next family only, plus
the peer-resolution suffix of the ESLint plugins `eslint-config-next` pulls in
(they now resolve `eslint` against `jiti` 1.21.7, already in the tree for
Tailwind, instead of 2.7.0; the plugin versions themselves did not move).

Verified: web type-check, lint (0 errors), tests (6,198), the full real-browser
suite on the production build, and `check:bundle`. The bundle report now lists
`src/app/global-error.tsx` as its own route, `/_global-error` (765 KB, next to
`/_not-found` at 771.4), which 16.4.1 did not report; it was added to the
baseline alone, every other route within its old value.

After it, `pnpm audit` lists no `next` advisory; left as it was: the low
`fast-xml-parser` advisory (GHSA-474x-hrwr-fgx4, backend, under the audit
level).

## Node 24.22.2 everywhere, after a Dockerfile-only bump was merged (2026-11-30)

Dependabot #189 moved only the API image to `node:24.22.2-alpine` (index digest
`sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8`). It
was merged without CI on the owner's order (Actions billing), and check 5 of
`check-manifest-overrides.mjs` then failed `check:lockfile` on master, as it is
meant to. `.nvmrc`, CI `NODE_VERSION` and CLAUDE.md follow to 24.22.2, so the
four pins agree again; `engines` stays `24.x`.

Not verified locally: the runner image was not built (Docker Desktop was not
running), and the backend suites ran on the local 24.22.1, not 24.22.2. Build
the image once before the next API deploy.

## Node 24.22.3, the security release after 24.22.2 (2026-12-01)

The official release list (nodejs.org/dist/index.json, read 2026-12-01) has
24.22.3 (2026-11-10, `security: true`) and 24.23.0 (2026-11-30, not a security
release, npm 11.19.1 -> 11.21.3). 24.22.3 is the lowest release with the
security fixes and keeps 24.22.2's npm 11.19.1, V8 13.6.233.17 and module ABI
137, so native addons (argon2, zstd) need no other change. 24.23.0 was one day
old and moves npm; it is left for a later bump.

`.nvmrc`, CI `NODE_VERSION`, the three `FROM` lines (index digest
`sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`, read
with `docker buildx imagetools inspect node:24.22.3-alpine`) and CLAUDE.md say
24.22.3; `engines` stays `24.x` (Vercel takes the major from it and cannot pin a
patch). `check:lockfile` check 5 passes: "Node 24.22.3 in .nvmrc and all 4
pins".

Verified the same day: the backend image built from this commit's tree
(`docker build`, exit 0), and inside it `node --version` prints v24.22.3,
`argon2` loads, and `@mongodb-js/zstd` compresses a buffer and decompresses it
back to the same bytes. Two earlier builds failed for local reasons, not the
bump: a 30-minute timeout, then a build context streamed through `tar` that
ignored `.dockerignore`. Build from a directory, not a stdin tar.

## firebase-admin 14.5.1, and four advisories cleared inside their lines (2026-12-03)

The backend moves `firebase-admin` to 14.5.1 (exact pin) for the browser-alert
work (Installation IDs, `MERCHANT_NEW_ORDER` web push). The push result codes
the API maps (`push-device-result.util.ts`) are unchanged in 14.5.1; the unit
suite and the 112 push integration tests ran green on it.

`pnpm audit --audit-level=high` then showed nine high or critical advisories,
all already present on the feature branch before the bump (none came from v14).
Each is fixed by raising an existing override floor, or adding one, inside the
line in use:

| Package             | Path                                                 | Was    | Override                  | Now    |
| ------------------- | ---------------------------------------------------- | ------ | ------------------------- | ------ |
| `websocket-driver`  | firebase-admin > @firebase/database > faye-websocket | 0.7.5  | `^0.8.2`                  | 0.8.3  |
| `engine.io`         | socket.io                                            | 6.6.11 | `^6.6.12`                 | 6.6.13 |
| `ws`                | socket.io-client > engine.io-client                  | 8.21.0 | `^8.23.0`                 | 8.23.1 |
| `cross-spawn` (dev) | eslint                                               | 7.0.6  | `cross-spawn@^7` `^7.1.0` | 7.1.2  |

`websocket-driver` 0.7 to 0.8 crosses a 0.x minor, which the policy treats as a
major. The backend never opens the Realtime Database (no
`firebase-admin/database` import), so the path does not run in the API; it was
still executed once: a faye-websocket 0.11.4 server and client echo a message
over driver 0.8.3 (scratch script, round trip `echo:hello`). faye-websocket
0.12.0 itself requires `websocket-driver >=0.8.0`, so 0.8 is the line its
maintainer moved to.

No app manifest declares any of the four, so there is no declaration to raise.
After: 0 high, 0 critical; `check:lockfile`, backend `check:ts` and lint green.

2026-12-05: master raised these floors again for newer advisories
(websocket-driver ^0.8.3, engine.io ^6.6.13, cross-spawn ^7.1.1); see the next
entry. This branch keeps master's.

## Advisories published after 2026-12-03, fixed with the Node PR (2026-12-05)

**Why.** The first full CI run in weeks (PR #217, run 47497168643) failed
`security`: `pnpm audit --audit-level=high` listed 2 critical and 13 high
advisories in five packages. The weekly master run had stopped at its plan step
since 2026-11-16, so none of them was caught earlier.

| Package          | Was    | Advisory floor | Now (resolved) | How                                 |
| ---------------- | ------ | -------------- | -------------- | ----------------------------------- |
| mongoose         | 8.24.7 | 8.24.10        | 8.24.10        | backend pin, inside its major       |
| websocket-driver | 0.7.5  | 0.8.3          | 0.8.3          | override `^0.8.3`                   |
| engine.io        | 6.6.11 | 6.6.13         | 6.6.13         | override `^6.6.13`                  |
| ws               | 8.21.0 | 8.23.0         | 8.23.1         | override `^8.23.0`                  |
| cross-spawn      | 7.0.6  | 7.1.1          | 7.1.2          | override `cross-spawn@^7`: `^7.1.1` |

mongoose takes the version the advisory (GHSA-xfcm-rmv3-crmq) names as fixed,
not the newest 8.24.12 (four days old), as 8.24.7 did on 2026-11-11. The other
floors are those of `chore/firebase-admin-14` (800ea3ec) raised to the newer
advisories. After the change `pnpm audit --audit-level=high` reports 1 low and
15 moderate (2 ignored), no high or critical; `check:lockfile` passes.

The lockfile was regenerated with the pinned pnpm 10.17.0, which drops 80
`libc: [glibc]` lines a newer pnpm wrote; those hunks were left out, so the diff
holds only the five packages and `websocket-extensions` (0.1.4 to 0.3.0, pulled
by websocket-driver 0.8).

## The 8 open Dependabot alerts: two fixed in their lines, three accepted (2026-12-07)

Open on 2026-12-07: glob #341 / #337 / #336, minimatch #339 / #310, terser #340,
fast-xml-parser #338 / #316, all moderate or low.

| Package         | Was    | Advisories                               | Now (resolved) | How                    |
| --------------- | ------ | ---------------------------------------- | -------------- | ---------------------- |
| terser          | 5.46.0 | GHSA-6jpm-p5cq-9q44 (5.51.3)             | 5.51.4         | new override `^5.51.3` |
| fast-xml-parser | 5.7.2  | GHSA-7cfw-w2rf-f3jc, GHSA-474x-hrwr-fgx4 | 5.12.1         | override to `^5.12.1`  |

Both stay in their major and inside the ranges their consumers declare
(`metro-minify-terser` `^5.15.0`, `terser-webpack-plugin` `^5.31.1`,
`@google-cloud/storage` `^5.3.4`). terser is Metro's minifier, so every mobile
release bundle runs it: proved by `check:release-bundle`, and the web production
build. fast-xml-parser reaches backend production through `firebase-admin` ->
`@google-cloud/storage`, which no backend code calls (Supabase holds the files).
5.12 brings three packages new to the tree, `anynum`, `is-unsafe` and
`xml-naming`, with `@nodable/entities` 2 -> 3, `strnum` and
`path-expression-matcher` inside their lines: all published by fast-xml-parser's
own maintainer (NaturalIntelligence), checked with `npm view`.

**Already accepted, never dismissed.** GHSA-3g3m-2fjr-6pw4 (#336, glob 9 / 10;
13 is at the fixed 13.0.7) and GHSA-g3hv-75wg-m249 (#310, minimatch 8 / 9 / 10)
went into `ignoreGhsas` on 2026-11-07 (the two entries above); their alerts were
to be dismissed with a pointer here and were not.

**Accepted.** No release inside the majors in use fixes these (`npm view`,
2026-12-07: glob 13 ends at 13.0.7, minimatch 10 at 10.2.6):

- GHSA-c6wh-w8c3-cv3g (#341, glob <= 14.0.5): an absolute `ignore` pattern is
  skipped when `root` / `cwd` contains braces.
- GHSA-qxr8-q827-836c (#337, glob 13.0.5 - 14.0.5): `ignore` patterns are not
  held to `braceExpandMax`.
- GHSA-c859-jr93-m5j4 (#339, minimatch 7.4.0 - 11.0.7): `minimatch.escape()`
  output can match more or less than the literal.

`pnpm why -P` in each app: backend production has no glob or minimatch. Web and
mobile reach glob 13.0.7 / minimatch 10.2.6 only through Sentry's bundler
plugins (`@sentry/bundler-plugin-core` 5.3.0, `@sentry/bundler-plugins`
10.73.0), run by `next build` and the release bundle to find source maps. Their
one glob call takes `ignore` from our `sourcemaps.ignore` option, and neither
calls `escape()`. Our build roots (`C:\WFA`, Vercel's `/vercel/path0`, the
Docker `/app`) have no braces. So no input from outside reaches any of the
three, and nothing they touch ships to a user. Fixing them means glob 14 and
minimatch 11 under consumers declaring `^13` and `^10`: the cross-major case.

Added to `pnpm.auditConfig.ignoreGhsas`. Re-check when `@sentry/nextjs` or
`@sentry/react-native` resolves glob >= 14.0.6, if glob 13 or minimatch 10 gets
a backport, or the day any code passes outside input to glob or minimatch. The
five accepted alerts are dismissed on GitHub ("tolerable risk", pointing here)
once this merges.

**Lockfile.** Any manifest edit now makes pnpm 10.17.0 re-resolve optional
peers: mobile's `ts-node` (under Jest) and `terser-webpack-plugin` contexts lose
`@swc/core`, an optional peer they use only in swc mode, which mobile does not
run. The resolved package set changes only in the rows above (compared from the
`packages:` section before and after). The pins of `bull`, `google-auth-library`
and `@react-native-google-signin/google-signin` (caret to the version already
resolved) are in the same lockfile change.

## MongoDB driver 6.22.0, and the SRV redirect refused at boot (2026-12-09)

Two driver advisories, published after `master` last went green, failed the
`security` job on every branch (first seen on PR #226).

**Fixed inside the line.** GHSA-77w5-j825-v4qm (high, CVE-2026-119179,
mongodb >= 6.11.0 < 6.22.0): with `timeoutMS` set, a write that timed out left
its reply unread on a pooled connection, and the next operation on it read
another user's reply. Nothing in the backend sets `timeoutMS` (searched `src/`,
`scripts/`, `test/`), so it was not reachable; patched anyway. Mongoose 8
declares `mongodb ~6.20.0` up to its last 8.x (8.24.13, `npm view`), so the
backend's own `mongodb` and Mongoose's copy are both moved by the override
`mongodb@^6: ^6.22.0` and the manifest `^6.22.0`. The resolved package set
changes in that one row (`mongodb@6.20.0` to `6.22.0`, compared from the
`packages:` section); the other lockfile lines are the optional-peer rewrite
described in the entry above. Proven by the full `test:db:local` on the real
replica set and `check:all`.

**Accepted, with the workaround enforced.** GHSA-qmhq-mh7j-xr7c (critical,
CVE-2026-126837, mongodb >= 3.3.3 < 7.8.0): with a `mongodb+srv://` string, a
crafted SRV record sends the connection to a host outside the cluster's domain,
and TLS does not stop it. It needs control of the DNS answers the driver gets.
Production used an Atlas `mongodb+srv://` string, so it was reachable. The only
fix is driver 7.8.0, which Mongoose 8 cannot load: it means Mongoose 9 (driver
`~7.9`), a cross-major move of the whole data layer
(`.claude/work/mongoose-9-driver-7.md`). Until then the advisory's own
workaround is enforced in code rather than in a runbook:
`src/database/srv-connection-guard.ts` refuses a `mongodb+srv://` string at app
boot (`env.validation.ts`), in the release step and index scripts
(`resolveDatabaseUrl`) and in the two admin seeds, and lifts itself once the
driver Mongoose loads is >= 7.8.0. Production's `DATABASE_URL` moves to the
standard `mongodb://` string listing the three hosts
(`ac-s2npqht-shard-00-0{0,1,2}.puzhwhb.mongodb.net:27017`, replica set
`atlas-k60l0b-shard-0`, `authSource=admin`, from the cluster's public SRV and
TXT records) before this deploys; until it does, the release step refuses to
start and Render keeps the old version serving. If Atlas changes the cluster's
hosts (a tier change), that string must be updated. The backup job uses the
database tools (`mongodump`, Go), not the Node driver, and keeps its SRV string.
The ad hoc scripts under `scripts/` that read `DATABASE_URL` themselves are run
by hand and are not guarded; run them with the same `mongodb://` string.

Added to `pnpm.auditConfig.ignoreGhsas`. Re-check when the backend moves to
Mongoose 9, or if a 6.x driver release backports the SRV fix: then remove the
guard, this ignore entry and the seed-list requirement together
(`srv-connection-guard.spec.ts` fails on purpose once the installed driver is
fixed).

## protobufjs 8.8.1, css-what and the OIDC driver advisory accepted (2026-12-11)

Eight alerts opened on 2026-12-11. GitHub tried a security update for each, and
the four failed update jobs (`security_update_not_possible`,
`dependency_file_not_resolvable`) were recorded as failed checks on the master
commit of #227, so Render's "after checks pass" deploy never started; it was
deployed by hand. An alert with no possible update fails that job again, so each
one is fixed or accepted and dismissed.

**Fixed inside the line.** protobufjs 8.7.1 -> 8.8.1 (override `^8.6.6` ->
`^8.8.0`, the lowest patched 8.x): GHSA-vr58-973w-rrxh (`Any.fromObject`
recursion), GHSA-85hq-9rm8-3w8q (decoding across message boundaries),
GHSA-v773-3wx6-qc35 (oversized integer literals). It reaches backend production
through `firebase-admin` (`google-gax`, Firestore and messaging) and
`@nestjs/terminus`, and mobile through `@react-native-firebase/app`. Proven by
loading `firebase-admin/messaging` and `firebase-admin/firestore` with
`google-gax` resolving 8.8.1 and an int64 encode / decode round trip, then the
unit suites on pre-push. The resolved package set changes in that one row
(`packages:` section compared before and after); the other lockfile lines are
the optional-peer rewrite described in the 2026-12-07 entry.

**Accepted.** No release inside the majors in use fixes these (`npm view`,
2026-12-11):

- css-what 6.2.2, GHSA-4x64-245j-54h4 (raw CSS delimiters re-emitted in
  selectors), GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff (deep nesting
  overflows the stack). Fixed in 8.1.0; 6.2.2 is the last 6.x, and every
  `css-select` 5.x declares `css-what ^6.1.0` (`css-select` 7 moves to `^8`,
  under `react-native-svg` 15 and `svgo` 3, which declare `^5`): the cross-major
  case. `pnpm why css-what -P` in mobile: through `react-native-svg` (also as
  `react-native-progress`'s peer) and `react-native-svg-transformer` -> `svgo`.
  `react-native-svg` imports `css-select` only from its `src/css/` entry
  (`SvgCss`, `SvgCssUri`, `LocalSvg`), which its main entry never imports and no
  mobile code imports (`git grep` for `react-native-svg/css`, `SvgCss`,
  `LocalSvg`), so Metro does not bundle it. `svgo` runs at build time on the
  app's own SVG files. No selector from outside reaches the parser. Backend and
  web: not in their production trees.
- mongodb GHSA-c5cf-gf4q-92vj (OIDC `ENVIRONMENT` with an `OIDC_CALLBACK` sends
  the token to the connection string's host): fixed in 7.9.0, which Mongoose 8
  cannot load (the 2026-12-09 entry). The backend uses no OIDC: no
  `MONGODB-OIDC`, `authMechanism` or OIDC callback anywhere in `src/` or
  `scripts/`, and the connection string is only `DATABASE_URL`.

Added to `pnpm.auditConfig.ignoreGhsas`; the alerts are dismissed on GitHub as
"tolerable risk" pointing here, with the two mongodb alerts of the 2026-12-09
entry (GHSA-qmhq-mh7j-xr7c, accepted there) and the five of the 2026-12-07 entry
(glob, minimatch), so no open alert is left without an update. Re-check:
css-what when `react-native-svg` or `svgo` moves to `css-select` 7, or the day
the app imports `react-native-svg/css`; mongodb with the Mongoose 9 move
(`.claude/work/mongoose-9-driver-7.md`), or the day the backend uses OIDC.
