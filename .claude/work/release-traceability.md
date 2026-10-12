---
status: in-progress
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
- [ ] After the next backend deploy: a Sentry event from production shows the
      deployed commit as its release.
- [ ] Web release: `@sentry/nextjs` names the release after
      `VERCEL_GIT_COMMIT_SHA` when the build has one. Deployments without git
      metadata have none. Confirm the next git-triggered production deploy
      carries `meta.githubCommitSha` (or the GitLab equivalent) and that its
      Sentry events show that release.
- [ ] Tag each production release (`vYYYY.MM.DD-N`) on the deployed commit.

## Decisions

1. **2026-10-12 - The commit, not a version number, is the release.** Every
   build is `1.0.0`, so the package version distinguishes nothing. The commit is
   already validated by `getReleaseIdentity` (40 hex characters or `unknown`),
   so a malformed value can never become a release name.
2. **2026-10-12 - The web environment helper reads literal `process.env.X`.**
   Next.js inlines only that form into the browser bundle; a helper that took
   `process.env` as a parameter would have reported `undefined` in the browser.

## Open questions

- Non-blocking: how were `dpl_52RWQ5...` and `dpl_8qXRsx...` (2026-10-12)
  created? Empty `meta` means they were not built from a git push, so they carry
  no commit. If they came from the CLI or a dashboard redeploy of such a
  deployment, the release process should go through the mirror push instead.
