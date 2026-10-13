# Rollback: a release broke production

**Decide first: roll back or roll forward.** A rollback restores old code but
never old data. If the bad release changed stored data or indexes, rolling the
code back can be worse than the bug. Check `.claude/work/*.md` for migrations
that ran after the deploy you would return to.

Known boundary: once the refund index migration has dropped `orderId_1`
(`.claude/work/refund-index-migration.md`, step D3), the API must only run
builds that **contain** commit `7784777e`. Dates do not tell you this:
`9a123b06` is newer than `7784777e` and does not contain it. Check the commit of
the deploy you want to return to:

```powershell
git merge-base --is-ancestor 7784777e <commit>; if ($LASTEXITCODE -eq 0) { "contains 7784777e" } else { "DOES NOT contain 7784777e - do not roll back to it" }
```

Prefer **roll forward** when the problem is not urgent: revert the commit on a
branch (`git revert <sha>`), open a pull request, merge it once CI is green (the
`master` ruleset requires the `ci` check). Render deploys it after CI passes
(dashboard setting **After CI Checks Pass**, on GitHub since 2026-10-13) and
Vercel deploys the web on the same push.

## API (Render)

1. Render dashboard -> `toofreshtowaste` -> **Deploys**.
2. Pick the last good deploy (see the boundary above) -> **Rollback** ->
   **Rollback to this deploy**.
3. What Render restores (render.com/docs/rollbacks): the build artifact, start
   command, health check path, Docker command, instance count **and environment
   variables**. Not restored: compute plan, custom domains, disks.
   - If a secret was rotated after that deploy, the rollback brings the old
     (revoked) value back. Re-enter the current value in **Environment**
     straight after the rollback.
4. A dashboard rollback **turns auto-deploy off**. Once the fix is merged and
   its pipeline is green:
   - set **Settings -> Auto-Deploy** back to **After CI Checks Pass**, then
   - **Manual Deploy -> Deploy latest commit**. Turning auto-deploy back on does
     not deploy a commit that was merged while it was off.
5. Verify:
   - `https://api.toofreshtowaste.com/health/liveness` returns 200. For builds
     that contain `bd58c28c` (`git merge-base --is-ancestor bd58c28c <commit>`),
     `release.commit` must equal the deployed commit; for others, check the
     Render **Deploys** list.
   - No new errors in Sentry project `node` for 15 minutes.

## Web (Vercel, Hobby plan)

1. Vercel -> project `too-fresh-to-waste-web` -> production deployment tile ->
   **Instant Rollback**. Hobby can return only to the **immediately previous**
   production deployment (vercel.com/docs/instant-rollback).
2. While rolled back, Vercel does not put new deployments live. When the fix is
   deployed, use **Undo Rollback** on the same tile and **select the new, fixed
   deployment** in the dialog. Selecting the deployment you rolled away from
   brings the broken build back.
3. Web releases are automatic: Vercel builds every push to `master` of the
   GitHub repository (it does not wait for CI, so merge only green pull
   requests). The GitLab mirror it used before 2026-10-13 is no longer read.
4. Verify `https://toofreshtowaste.com` loads and signs in.

## Mobile

A published store release cannot be rolled back. Halt a staged rollout in Play
Console, and keep the API backward compatible with every app version still in
use.

## Afterwards

Add a row to the drill log in [README.md](README.md), and record the cause and
the missing check in the relevant `.claude/work` spec.
