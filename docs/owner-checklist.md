# Owner checklist

Steps only the owner can do: a device in hand, a Mac, a console login, money, or
a production account. Each line names the spec it came from; the spec item is
closed with a link to this file. Tick a line here when it is done, and add the
date. Started 2026-12-07 from `.claude/work/close-open-work.md`.

## Laptop

- [ ] **Local Redis password.** The local Redis no longer has a built-in
      password. Generate one (`openssl rand -base64 32`, or the command in
      `.env.example`), put it in the root `.env` as `REDIS_PASSWORD=...` and the
      same value in `apps/food-waste-backend/.env`, then
      `docker compose up -d redis` so the container restarts with it. Until
      then, `docker compose` refuses to start and `test:db:local` stops with
      "REDIS_PASSWORD missing". From: `close-open-work` (Wave 2).

## Phone (Android)

- [ ] **One device pass on the next production release.** Build the AAB
      (`docs/runbooks/android-release.md`), install it from Play internal
      testing on the OPPO, then check, in this order:
  1. Fresh install, cold launch 10 times: no crash, the app icon gives way
     straight to the first screen, no permission dialog before sign-in.
  2. Sign-in and registration: email (form errors show, first name only is
     enough), Google; Hermes runs zod 4 here, so a broken form shows at once.
  3. Switch the phone to Arabic: every screen reads right to left with no
     English left; then the largest font size in Android Settings.
  4. Fonts (Inter, Comfortaa) in en / fr / ar; the Facebook and Apple logos on
     Profile > Security.
  5. Signed in as a customer, a merchant and a driver: the main flow of each, a
     push notification arrives (FCM).
  6. Location: the chooser on Home; allow precise, deny, deny permanently,
     location services off before and during a search, airplane mode, come back
     from Settings; offers load each time.
  7. Checkout: refuse the location permission, then allow it from Settings.
  8. Settings, the consent sheets, pull to refresh on Orders.
  9. A Sentry event arrives from the release build.

  From: `open-work-2026-11-12` (device pass), `android-aab-size`,
  `checkout-resilience`, `location-offers-followups` (device pass, OPPO UI
  states), `mobile-typography-inter-comfortaa`, `mobile-untranslated-copy`,
  `no-visible-wait`, `review-followups-2-2026-10` (Hermes), `rn-0.87-upgrade`
  (signed-in pass), `signup-first-name-only`.

- [ ] **Maestro flows.** With the OPPO on USB:
      `pnpm --filter @foodwaste/mobile test:device` (see
      `apps/mobile/.maestro/README.md`). Run the signed-out flows, and the
      largest-text flow after setting the font size by hand in Android Settings
      (ColorOS refuses it over adb). From: `tooling-adoption` item 4.
- [ ] **Merchant browser alerts (#218).** After the API with #218 is deployed:
      sign in to the merchant dashboard in Chrome on the Android phone and on a
      computer, press Allow alerts, place a test order on that shop from another
      account. Expected on both: the alert arrives (the phone vibrates), stays
      on screen, and a tap opens the dashboard; repeat for both alert modes.
      From: `merchant-daily-availability` (Spike S, PR 2),
      `open-work-2026-11-12`.

## Mac (iOS)

- [ ] **First iOS build.** On a Mac, follow `docs/runbooks/ios-first-build.md`:
      regenerate the Xcode project (pbxproj) first, run `pod install` (the
      Podfile carries `LocationAccuracy`), build, and on a device check the
      checkout permission paths and the location chooser. From:
      `rn-0.87-upgrade` item 11, `location-offers-followups`,
      `checkout-resilience`, `open-work-2026-11-12`.

## Sentry

- [ ] **Uptime monitor on the API.** Alerts > Uptime: point the monitor at
      `https://api.toofreshtowaste.com/health/readiness`, every 5 minutes, email
      alert to the owner (today it watches `https://www.toofreshtowaste.com`).
      Accept: it shows green; pointed once at a path that answers 404, it raises
      an alert. From: `production-alerting`, `open-work-2026-11-12`.
- [ ] **Cron monitors.** Crons page: 7 days green except during deploys. From:
      `production-alerting`.
- [ ] **Release of a production event.** After the next backend deploy, open any
      production event: its release is the deployed commit. From:
      `release-traceability`, `open-work-2026-11-12`.
- [ ] **Preview environment.** After the next Vercel preview deploy, raise an
      error on it: the event is filed under `preview`, not `production`. From:
      `release-traceability`, `open-work-2026-11-12`.

## Render

- [ ] **Plan.** Service `toofreshtowaste` > Settings > Instance type: Free to
      Starter (0.5 CPU, no spin-down; budget memo 2026-12). Then tell Claude, so
      `render.yaml` (`plan: free`) is changed to match. From:
      `backend-cpu-bursts`, `open-work-2026-11-12`.
- [ ] **Refund index logs.** Logs, last 7 days, search `E11000` and
      `refund_requests`: expected no match (the Sentry search timed out on
      2026-12-06). From: `refund-index-migration` D5, `open-work-2026-11-12`.
- [ ] **Retired device-session keys.** Those keys were written to Redis Cloud
      before 2026-10-13, before Redis moved to Render Key Value on 2026-10-16.
      If the Redis Cloud database is deleted (below), skip this line. Otherwise,
      from the laptop with `REDIS_URL` set to the Redis Cloud URL:
      `pnpm --filter @foodwaste/backend maintenance:device-session-keys` (dry
      run, counts only), then `maintenance:device-session-keys:execute`. From:
      `session-revocation-resilience`, `open-work-2026-11-12`.
- [ ] **Database URL without `mongodb+srv://`, before the MongoDB driver PR
      merges.** Service `toofreshtowaste` > Environment > `DATABASE_URL`:
      replace the `mongodb+srv://` string with the standard `mongodb://` string
      that lists the three hosts
      (`ac-s2npqht-shard-00-0{0,1,2}.puzhwhb.mongodb.net:27017`), with
      `replicaSet=atlas-k60l0b-shard-0`, `authSource=admin`, `tls=true` and the
      same user, password and database name. Atlas > Connect > Drivers shows the
      full string if the old-driver option is chosen. Save (a redeploy of the
      current version works with either string), check the service is healthy,
      then merge. Until it is changed, the release step refuses to start and
      Render keeps the old version serving. From: `mongoose-9-driver-7`,
      `docs/decisions/dependency-history.md` (2026-12-09).

## Google Cloud

- [ ] **Web OAuth client.** APIs & Services > Credentials > the web OAuth
      client > Authorized JavaScript origins: `https://www.toofreshtowaste.com`
      and `https://toofreshtowaste.com` (and `http://localhost:3001` for local
      work). From: `merchant-social-signup`, `open-work-2026-11-12`.
- [ ] **Places quota cap (optional).** APIs & Services > Places API > Quotas: a
      daily cap so a bug cannot run up a bill. From: `merchant-social-signup`.
- [ ] **Staging app sign-in (optional).** The `.staging` Android flavour has no
      OAuth client, so Google sign-in fails there. Run
      `cd apps/mobile/android && ./gradlew signingReport`, take the SHA-1 of the
      staging variant, and create an Android OAuth client for package
      `com.toofreshtowaste.app.staging` with it. From:
      `docs/superpowers/plans/2026-05-19-google-signin.md` Task 9 Step 4.

## Vercel

- [ ] **Google client id.** Project > Settings > Environment Variables,
      Production: `NEXT_PUBLIC_GOOGLE_CLIENT_ID` equal to the backend's
      `GOOGLE_CLIENT_ID` (Render), then redeploy. From:
      `merchant-social-signup`.

## Language pass (en / fr / ar)

Run `pnpm dev`, then open each page in `/en/`, `/fr/` and `/ar/`. In Arabic the
layout mirrors and nothing reads as a raw key such as `dashboard.x.y`.

- [ ] Admin dashboard impact card: light and dark, and at 360 px wide. From:
      `impact-card`, `open-work-2026-11-12`.
- [ ] The marketing pages changed by `ink-pieces-and-copy-truth`. From:
      `ink-pieces-and-copy-truth`, `open-work-2026-11-12`.
- [ ] `/heroes` on a phone and a desktop. From: `heroes-wall`,
      `open-work-2026-11-12`.
- [ ] `/merchant/dashboard` fund ledger card: in Arabic the icon sits on the
      right and the number reads correctly. From: `merchant-fund-ledger-plan`
      Task 7 Step 8.
- [ ] Mobile copy: a native French reader and a native Arabic reader go through
      the app's fr and ar text before release. From: `mobile-hardcoded-strings`.

## Production data

- [ ] **Shops that #219 stops.** Before the API with #219 is deployed, a
      read-only count in Atlas (Data Explorer, or `mongosh` with a read-only
      user) of live shops whose owner is not ACTIVE; each stops taking orders on
      deploy:
      `db.establishments.aggregate([{ $match: { status: 'active' } }, { $lookup: { from: 'users', localField: 'ownerId', foreignField: '_id', as: 'o' } }, { $match: { 'o.status': { $ne: 'active' } } }, { $count: 'n' }])`.
      From: `open-work-2026-11-12`.
- [ ] **A real location manager.** Sign in as a location manager on the web: the
      dashboard shows non-zero figures for the assigned shop. From:
      `location-manager-merchant-attribution`.

## Accounts to delete

- [ ] **Redis Cloud.** Unused since 2026-10-16. On Render, service
      `toofreshtowaste` > Environment: delete `REDIS_HOST`, `REDIS_PORT`,
      `REDIS_PASSWORD`, `REDIS_USERNAME`, `REDIS_TLS`, `REDIS_TLS_PORT` (keep
      `REDIS_URL`). Then delete the database and the account in the Redis Cloud
      console. From: `durable-deadlines`, `docs/runbooks/redis-migration.md`
      ("After 7 days"), `docs/runbooks/credential-compromise.md`.
- [ ] **The frozen GitLab project.** GitLab > project > Settings > General >
      Advanced > Delete project. Then tell Claude, so the mention in
      `docs/runbooks/credential-compromise.md` goes. From:
      `gitlab-ci-validation`, `credential-compromise.md`.

## Snyk

- [ ] **Open-source scan.** When the Snyk account has quota, run the scan
      described in `docs/security/post-closure-todo.md` (P1); or tell Claude
      that GitHub Dependabot replaces it, and the item is closed. From:
      `docs/security/post-closure-todo.md`.
