# Operational runbooks

Procedures for the incidents most likely to need them, written for the current
platform: API on Render (`toofreshtowaste`, `srv-d9o7sjrm8hqs73fn8fbg`, custom
domain `api.toofreshtowaste.com`), web on Vercel (Hobby), both deployed from
`master` of the GitHub repository `salemwch/too-fresh-to-waste` since
2026-10-13, MongoDB Atlas (Free cluster), Sentry.

| Runbook                                              | Use it when                               |
| ---------------------------------------------------- | ----------------------------------------- |
| [rollback.md](rollback.md)                           | A release broke production                |
| [restore.md](restore.md)                             | Taking a backup; data lost or corrupted   |
| [credential-compromise.md](credential-compromise.md) | A secret, token or account may be exposed |
| [android-release.md](android-release.md)             | Shipping a new build to Google Play       |
| [ios-first-build.md](ios-first-build.md)             | Building the iOS app on a Mac, first time |
| [access-token-keys.md](access-token-keys.md)         | Moving access tokens to ES256 (F-07)      |
| [redis-migration.md](redis-migration.md)             | Moving production Redis to Render         |

A runbook is only trusted after it has been walked through once. Record every
drill and every real use below, with what did not match the page, and fix the
page in the same change.

## Drill log

| Date       | Runbook                                  | Real or drill | Result                                                                                                                                                                         | Time to recover               | Page fixed?                                                                      |
| ---------- | ---------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------- |
| 2026-10-16 | [redis-migration.md](redis-migration.md) | Real          | Cutover to Render Key Value: boot of `1259c75a` at 20:20 UTC logged `Redis ready (TLS: false, Port: 6379)` and `maxmemory-policy is noeviction`, no auth errors, readiness 200 | n/a (no outage; one redeploy) | Yes: production used a `REDIS_URL`, so the rollback restores the Redis Cloud URL |
