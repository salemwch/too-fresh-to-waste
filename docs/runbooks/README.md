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
| [access-token-keys.md](access-token-keys.md)         | Moving access tokens to ES256 (F-07)      |
| [redis-migration.md](redis-migration.md)             | Moving production Redis to Render         |

A runbook is only trusted after it has been walked through once. Record every
drill and every real use below, with what did not match the page, and fix the
page in the same change.

## Drill log

| Date | Runbook | Real or drill | Result | Time to recover | Page fixed? |
| ---- | ------- | ------------- | ------ | --------------- | ----------- |
|      |         |               |        |                 |             |
