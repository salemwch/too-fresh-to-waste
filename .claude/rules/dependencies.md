---
paths:
  - '**/package.json'
  - 'pnpm-lock.yaml'
  - 'pnpm-workspace.yaml'
  - '.npmrc'
  - 'patches/**'
  - '**/Dockerfile'
  - '.nvmrc'
  - '.github/dependabot.yml'
  - 'apps/mobile/android/**/*.gradle'
  - 'apps/mobile/android/gradle/**'
---

# Dependency & Vulnerability Policy

Every rule here was paid for by a real incident. The dated record of each one,
with the wrong reasoning left visible, is in
[`docs/decisions/dependency-history.md`](../../docs/decisions/dependency-history.md).
Read the matching entry before touching a package it names (brace-expansion,
decode-uri-component, image-size/Metro, nodemailer, braces, sprintf-js,
postcss-selector-parser, express, uuid, prebuild-install, next, Gradle/Kotlin,
Node), and append a new dated entry for every bump or accepted advisory.

## Bumping for an advisory

1. **Stay inside the current major.** Take the lowest patched version in the
   major in use (`npm view <pkg>@<major> version`).
2. **Transitive packages go through `pnpm.overrides`** in the root
   `package.json`, never a new direct dependency.
3. **Prefer a version-scoped selector (`pkg@^2`)** over `parent>child`: a
   `parent>child` selector only covers the parents you list. Use `parent>child`
   only to hold one consumer back. Split by major when the lines diverge.
4. **Bound every override at the resolved major** (`^x`, never `>=x`, `*` or
   `latest`; `check:manifests` enforces it). For `0.x`, a caret holds the minor.
5. **When an override clears an advisory, fix the app manifest too.**
   `pnpm audit` reads the resolved tree; Dependabot reads the declaration.
6. **Read the consumer first.** A dependency nothing loads at runtime is
   removed, not bumped.
7. **Verify after every bump:** `pnpm audit --audit-level=high`,
   `pnpm type-check`, the three test suites, the web production build,
   `pnpm check:lockfile`.

## Cross-major is the dangerous case

A fix that crosses a major is a breaking change wearing a security hat. It
installs, type-checks, bundles and passes tests, then fails only when the code
path runs (ESLint `expand is not a function`; every deep link with a query
param; every Metro image asset). **Bundling is not running.** Prove it by
executing the consumer, or by comparing build output before and after. If no
test executes the path, write one first (e.g. mobile `linking.test.ts`).

## Accepting an advisory

Never silently. Add it to `pnpm.auditConfig.ignoreGhsas` and append to the
history file: which paths, whether it ships, what the fix would break, and the
trigger to re-check.

**"Dev-only" / "build-time only" is a claim to prove**, with `pnpm why <pkg> -P`
**inside every app** (backend, web, mobile). The workspace root has no
production dependencies, so a root check proves nothing. Dependabot's `scope`
field is not reliable.

## Toolchain moves together

- Node: `.nvmrc`, CI `NODE_VERSION`, every Dockerfile `FROM` (digest-pinned) and
  `engines` move in one change (`check:lockfile` enforces it). Node majors are
  ignored in Dependabot.
- Metro's packages move as one family (`metro*@^0.83` overrides).
- Gradle >= 9.7 and kotlin-stdlib >= 2.4 are ignored until React Native's Gradle
  plugin moves to Kotlin 2.4. No CI builds Android: build any Gradle update
  locally (`assembleDevDebug`) before merging.

## Never

- Floating `latest`, or an open-ended override range.
- Resolving a `pnpm-lock.yaml` conflict by taking a side: regenerate from the
  merged manifests, then `pnpm check:lockfile`.
- A `package.json` edit without `pnpm fix:lockfile` in the same commit.
- `--no-frozen-lockfile` to make a deploy install.
- On Windows, a hoisted-linker `ENOENT ... _tmp_*` on install: delete only that
  package's `node_modules/<pkg>` folder and reinstall (pnpm#6534).
