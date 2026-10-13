# Credential compromise: a secret, token or account may be exposed

**Order:** revoke or rotate at the source -> update every place that holds it ->
redeploy -> verify -> check the provider's access log -> record. Rotate first,
clean up second: removing a secret from the repository does not make it safe,
because history and copies keep it.

If the secret was committed, `secrets:changes` in the pipeline catches it. Add
its gitleaks fingerprint and category to `.gitleaks-known-history.txt` after it
is rotated; never rewrite history as the first move.

**Redeploys are part of the rotation.** Render: save the variable and deploy.
Vercel: environment changes reach only new deployments, and pushing an unchanged
`master` builds nothing, so use **Deployments -> current production ->
Redeploy**.

## Where each secret lives

Values are never written here. "Render" means the `toofreshtowaste` service ->
**Environment**. Read by the backend unless noted; inventory taken from the code
on 2026-10-12.

| Secret                                         | Held in                             | Rotate at                               | Effect of rotating                                                                                                                                                           |
| ---------------------------------------------- | ----------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` (Atlas user)                    | Render, password manager            | Atlas -> Database Access                | Create a new user, switch Render to it, then delete the old one: no downtime                                                                                                 |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Render                              | Redis provider console                  | Queues and rate limits reconnect after the redeploy                                                                                                                          |
| `JWT_SECRET`                                   | **Render and Vercel**               | Generate 32+ random bytes               | Access tokens end; the web middleware checks them with the same value (`apps/web/src/middleware.ts:70`), so redeploy both. Also ends CSRF tokens when `CSRF_SECRET` is unset |
| `JWT_REFRESH_SECRET`                           | Render                              | Generate 32+ random bytes               | Every user is signed out                                                                                                                                                     |
| `CSRF_SECRET`                                  | Render (optional)                   | Generate 32+ random bytes               | CSRF tokens reissue. When unset, CSRF signing uses `JWT_SECRET` (`auth/services/csrf.service.ts:19-20`)                                                                      |
| `COOKIE_SECRET`                                | Render                              | Generate 32+ random bytes               | Signed cookies reissue. Required in production (`config/env.validation.ts:164-167`): the API refuses to boot without it                                                      |
| `KONNECT_API_KEY`                              | Render                              | Konnect dashboard                       | Payments fail until Render has the new key                                                                                                                                   |
| `RESEND_API_KEY`                               | Render                              | Resend dashboard                        | Email stops until updated                                                                                                                                                    |
| `FIREBASE_SERVICE_ACCOUNT`                     | Render                              | Google Cloud -> IAM -> service accounts | Create the new key, deploy, then delete the old key                                                                                                                          |
| `SUPABASE_SERVICE_ROLE_KEY`                    | Render                              | Supabase -> project API settings        | Check whether rotation also changes the public key used by clients before rotating                                                                                           |
| `RECAPTCHA_SECRET_KEY`                         | Render                              | Google reCAPTCHA admin                  | Captcha checks fail until updated                                                                                                                                            |
| `GOOGLE_PLACES_API_KEY`                        | Render                              | Google Cloud -> APIs -> Credentials     | Address search fails until updated                                                                                                                                           |
| `GEOAPIFY_API_KEY`                             | Render                              | Geoapify dashboard                      | Geocoding through Geoapify fails until updated                                                                                                                               |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`     | Render                              | Twilio console                          | SMS is off (`SMS_ENABLED=false`); rotate anyway                                                                                                                              |
| `SENTRY_DSN`                                   | Render, apps                        | Sentry -> Client Keys                   | Low value (it only sends events); rotate if abused                                                                                                                           |
| `PRIVACY_ENCRYPTION_KEY`                       | Render                              | -                                       | Read only to warn when missing (`users/services/privacy-compliance.service.ts:250`); confirm nothing stored depends on it before rotating                                    |
| `PAYMENT_ENCRYPTION_KEY`                       | Render (optional)                   | -                                       | Declared (`config/env.validation.ts:174`), never read                                                                                                                        |
| `SENTRY_AUTH_TOKEN`                            | Vercel (source-map upload)          | Sentry -> Auth Tokens                   | Builds stop uploading source maps until updated                                                                                                                              |
| Android upload keystore and passwords          | Workstation (`keystore.properties`) | Play Console -> App integrity           | Upload-key reset is possible only with Play App Signing                                                                                                                      |
| `GOOGLE_PLAY_JSON_KEY`                         | Workstation (Fastlane)              | Google Cloud -> service account keys    | Fastlane uploads fail until updated                                                                                                                                          |
| `ADMIN_PASSWORD`, `NEW_ADMIN_PASSWORD`         | Workstation (seed scripts only)     | Change the admin account's password     | Not used by the running API                                                                                                                                                  |

Platform accounts (GitHub, Render, Vercel, Atlas, Sentry, Firebase, Supabase,
Google Play, the frozen GitLab project until it is deleted): change the
password, sign out other sessions, revoke personal and project access tokens,
read the audit log, and confirm two-factor authentication is on.

## One user account is compromised

- **Admin:** suspend the account. Any status other than `ACTIVE` rejects the
  user's access tokens on the next HTTP request
  (`auth/strategies/access-token-subject.ts:84-86`).
- **User-driven:** "log out of all devices" (`POST /api/v1/auth/logout-all`) or
  a password reset. Both revoke the refresh tokens and bump the user's token
  version (`auth/auth.service.ts:852`, `:1072`).

Either way, HTTP requests stop at once. WebSocket connections follow the same
account check (`websocket/socket-session.service.ts`):

- A new socket for the account is not authenticated. It may still connect
  anonymously and receive public broadcasts until the 30-second authentication
  timeout closes it.
- Sockets already open are closed within about 60 seconds, when each API process
  re-checks its sockets. A re-check that cannot reach the database keeps every
  socket until a later one succeeds.
- To close them sooner, restart the API (Render -> **Manual Deploy -> Restart
  service**).

Signing out of a single device does **not** close the account's other open
sockets: it revokes one refresh token and leaves the token version unchanged.
For a compromised account, always use one of the two actions above.

## Verify after any rotation

- `https://api.toofreshtowaste.com/health/readiness` returns 200.
- Sign in on web and on the mobile app.
- No new authentication or provider errors in Sentry for 15 minutes.
- Add a row to the drill log in [README.md](README.md).
