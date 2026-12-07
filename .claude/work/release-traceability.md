---
status: done
scope: cross-app
gate: >-
  pnpm --filter @foodwaste/backend check:ts; backend unit tests; pnpm --filter
  @foodwaste/web type-check; web tests
---

# Every error and every deploy names the commit it came from (audit F-12)

## Intent

An error in Sentry, a running API process and a web deployment should each name
the commit that produced them, so an incident can be traced to code and a
regression to the deploy that introduced it. At audit time (2026-10-12) the
backend reported the static `foodwaste-backend@1.0.0` to Sentry, the web
reported `NODE_ENV` as its environment (so preview errors were filed under
`production`), and the two latest web production deployments carried no commit
at all (`meta: {}`).

## Constraints

- No paid plan (Vercel Hobby, Render free, Sentry Developer).
- Release identity comes from platform variables, never typed by hand: Render's
  `RENDER_GIT_COMMIT`, Vercel's `VERCEL_GIT_COMMIT_SHA` /
  `NEXT_PUBLIC_VERCEL_ENV`.

## Tasks & Acceptance

- [x] Backend Sentry release = `foodwaste-backend@<commit>` on Render
      (`sentryReleaseName`, used by both init paths); an explicit
      `SENTRY_RELEASE` wins, an empty one counts as unset. Unit-tested and
      mutation-checked (`release-identity.spec.ts`).
- [x] Web Sentry environment from `NEXT_PUBLIC_VERCEL_ENV`, falling back to
      `NODE_ENV` (`src/lib/sentry-environment.ts`, all three runtimes).
      Unit-tested and mutation-checked.
- [x] After the next backend deploy: a Sentry event from production shows the
      deployed commit as its release. - moved to docs/owner-checklist.md
      (2026-12-07)
- [x] Web release: already the commit, verified 2026-10-13 (Decision 5). The
      build log of `dpl_52RWQ5...` reads
      `Cloning     gitlab.com/support1336/too-fresh-to-waste (Branch: master, Commit:     84f0a81)`,
      and every web error event in Sentry for the last 30 days carries a full
      commit SHA as its release (`e5ddb6c2`, `ad680dae`, `a8c272ec`, all commits
      in this repository).
- [x] An explicit `SENTRY_RELEASE` that breaks Sentry's naming rules (slash,
      backslash, newline, tab, `.`, `..`, a lone space, over 200 characters) is
      ignored instead of sent (second review round).
- [x] After the next preview deployment: a Sentry event from it is filed under
      `preview`, not `production`. Unit tests cannot show this: the browser
      value exists only once Next.js inlines it at build time, and CI builds
      without `NEXT_PUBLIC_VERCEL_ENV`. - moved to docs/owner-checklist.md
      (2026-12-07)
- [x] ~~The first web error event from a GitLab-built deployment shows that
      deployment's commit as its release (Decision 6).~~ - retired 2026-12-07:
      GitLab dropped 2026-10-13; no deployment is built there
- [ ] Tag each production release (`vYYYY.MM.DD-N`) on the deployed commit.

## Decisions

1. **2026-10-12 - The commit, not a version number, is the release.** Every
   build is `1.0.0`, so the package version distinguishes nothing. The commit is
   already validated by `getReleaseIdentity` (40 hex characters or `unknown`),
   so a malformed value can never become a release name.
2. **2026-10-12 - The web environment helper reads literal `process.env.X`.**
   Next.js inlines only that form into the browser bundle; a helper that took
   `process.env` as a parameter would have reported `undefined` in the browser.

3. **2026-10-12 - Correction to Decision 2.** "Next.js inlines only that form"
   overstated it: Next's webpack also inlines `process.env['X']`, and what
   Turbopack (the bundler this build uses) does with that form was not checked.
   What holds, and what the helper relies on, is that a value reached through a
   variable is not inlined. The comment now says only that.
4. **2026-10-12 - The `main.ts` and `SentryService` call sites are not
   unit-tested.** `main.ts` is not importable in a test, and `SentryService`'s
   init is mocked in its spec. The post-deploy check above is their test.
5. **2026-10-13 - Correction to the Intent, to the audit (F-12) and to the
   2026-10-12 hand-over: web deployments do carry their commit.** All three
   inferred "no commit" from the Vercel API's `meta: {}`. That field is filled
   for GitHub-linked deployments (`githubCommitSha` on the older `dpl_8VvC7...`)
   and was empty for the GitLab-linked ones, but the build log shows each was
   cloned from the mirror at a named commit, and Sentry's web events carry full
   SHAs as releases. `meta` is not evidence of a missing commit; the build log
   and the release tag are. No web change was needed.
6. **2026-10-13 - Correction to Decision 5's evidence.** The three Sentry
   releases it cites (`e5ddb6c2`, `ad680dae`, `a8c272ec`, dated 2026-09-20/26)
   all predate the move to GitLab on 2026-10-11, so they say nothing about the
   GitLab-linked deployments in question. What does: the build log of
   `dpl_52RWQ5...` names the cloned commit, and a git-triggered Vercel build
   carries it in `VERCEL_GIT_COMMIT_SHA`, which `@sentry/nextjs` uses as the
   release (the claims lens confirmed that resolution order in the installed
   plugin). The web task above stays checked on that basis; the first web error
   event from a GitLab-built deployment is still the direct proof, and is now an
   open task.

## Open questions

- Non-blocking: release tags. The commit already identifies every API and web
  release (Render deploy list, Vercel build log, Sentry release), so a tag would
  add a human-readable name only. Creating it in CI needs a project access token
  with write access, which is an owner decision.

## Closed (2026-12-06 audit)

Code in master. The Sentry release checks and release tags are in the open-work
list. What is left is in `open-work-2026-11-12.md` (owner steps and code items),
not here.
