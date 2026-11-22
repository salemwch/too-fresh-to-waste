# Notifications module

One service, `NotificationService`, delivers a message to a user through push
(FCM), email (Resend), SMS (Twilio) or in-app, records it as a `Notification`,
and applies the user's preferences. Other modules call it; the controller is
mostly the user's own inbox and settings. Delivery is durable: callers queue the
send on Bull and the processor performs it with retries.

Email recipient rules are described in
[`.claude/work/notification-email-channel.md`](../../../../.claude/work/notification-email-channel.md).

## Routes

Controller `notifications` (`controllers/notifications.controller.ts`),
`JwtAuthGuard` on the whole controller. `AdminOnlyGuard` on the three send
routes (`send`, `send/bulk`, `trigger/:trigger`: they send to whichever user the
body names) and on `GET stats`; every other route is the caller's own.

Controller `notifications/consents`
(`controllers/notification-consent.controller.ts`, signed in) and controller
`admin/notifications/engine`
(`controllers/notification-engine-admin.controller.ts`, `JwtAuthGuard` and
`AdminOnlyGuard` on the whole controller), and controller `notifications/sends`
(`controllers/notification-open.controller.ts`, signed in).

| Route                                                                      | Guard            | Service method                                                        | Notes                                                                         |
| -------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST notifications/send`                                                  | admin            | `NotificationService.sendNotification`                                | inline send, returns the outcome                                              |
| `POST notifications/send/bulk`                                             | admin            | `NotificationService.sendBulkNotification`                            | counts of successes and failures                                              |
| `POST notifications/trigger/:trigger`                                      | admin            | `NotificationService.sendTriggeredNotification`                       | renders the trigger's templates                                               |
| `GET notifications`                                                        | signed in        | `getUserNotifications`                                                | the caller's notifications, paged                                             |
| `GET notifications/unread/count`                                           | signed in        | `getUnreadCount`                                                      |                                                                               |
| `PATCH notifications/:id/read`                                             | signed in        | `markAsRead`                                                          | scoped to the caller                                                          |
| `PATCH notifications/read/all`                                             | signed in        | `markAllAsRead`                                                       |                                                                               |
| `GET` / `PATCH notifications/preferences`                                  | signed in        | `NotificationPreferencesService.getPreferences` / `updatePreferences` | channel switches, quiet hours, saved locations                                |
| `POST` / `DELETE notifications/device-token`                               | signed in        | `NotificationPreferencesService.addDeviceToken` / `removeDeviceToken` | one FCM token per call                                                        |
| `GET notifications/stats`                                                  | `AdminOnlyGuard` | `getNotificationStats`                                                | admin only                                                                    |
| `GET notifications/consents`                                               | signed in        | `NotificationConsentService.read`                                     | the favourite-back consent, and whether the app may ask                       |
| `PUT notifications/consents/favorite-back`                                 | customer         | `NotificationConsentService.decideFavoriteBack`                       | granted, revoked or not now, with its source and text version                 |
| `GET` / `PUT admin/notifications/engine/settings`                          | admin            | `EngineSettingsService.current` / `saveSettings`                      | versioned: a stale `baseVersion` is 409                                       |
| `GET admin/notifications/engine/history`                                   | admin            | `EngineSettingsService.history`                                       | newest first                                                                  |
| `POST admin/notifications/engine/rollback/:version`                        | admin            | `EngineSettingsService.rollback`                                      | appends a version with the old content                                        |
| `GET` / `PUT admin/notifications/engine/copy/favorite-back`                | admin            | `EngineSettingsService.current` / `saveCopy`                          | the admin's wording per locale; refused with a code per slot, locale and rule |
| `POST admin/notifications/engine/copy/favorite-back/preview` (`/:offerId`) | admin            | `engine/messages/favorite-back/favorite-back.preview.ts`              | the worst cases, or one real offer                                            |
| `GET admin/notifications/engine/stats?from&to`                             | admin            | `NotificationStatsService.read`                                       | daily outcome counts and rates over sent; Tunis days, at most 92              |
| `POST notifications/sends/:sendId/open`                                    | signed in        | `OutcomeRecorder.open`                                                | the caller's own sent push only (else 404); the first open counts             |

## Delivery

| Sub-area           | Where                                                                                                                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types and channels | `types/notification.types.ts`                                                                                                         | `NotificationType` (`push`, `email`, `sms`, `in_app`), `NotificationChannel` (the preference groups), `NotificationTrigger` (every message kind), status, priority                                                                                                                                                                                                                                                                                                                                                                                     |
| Dispatch           | `services/notification.service.ts`                                                                                                    | sanitises the request, checks preferences, saves the record, calls the channel service, updates status, emits `notification.sent`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Queue              | `notifications.constants.ts`, `processors/notification.processor.ts`                                                                  | queue `notifications`, job `send-notification`; 5 attempts, exponential backoff from 2 s                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Push               | `services/push-notification.service.ts`                                                                                               | FCM through the Firebase Admin SDK, to every device the user registered (the 10 most recent; a token stored twice counts once), with one account per token (registering a token releases it from every other user) and dead tokens pruned. `dispatch` answers per device (`DeviceDispatchResult`), `send` keeps the legacy single result: a success when any device accepted. No device token or no SDK is a permanent failure                                                                                                                         |
| Email              | `services/email-notification.service.ts`                                                                                              | Resend over HTTP; mails the account's own address and language; skips `DELETED` and `ANONYMIZED`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| SMS                | `services/sms-notification.service.ts`, `phone-validator.service.ts`, `opt-out-manager.service.ts`                                    | Twilio, with opt-out records and cost and balance monitoring                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Templates and copy | `services/template.service.ts`, `i18n/notification-copy.ts`                                                                           | stored templates per trigger; account and establishment notices in en, fr, ar from `User.preferences.language`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Preferences        | `services/notification-preferences.service.ts`                                                                                        | channel switches, quiet hours (overnight ranges, validated IANA zone), device tokens, saved locations                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Analytics          | `services/notification-analytics.service.ts`                                                                                          | consumes `notification.sent`, `.delivered`, `.opened`, `.clicked`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Consent            | `consent/favorite-back-consent.ts`, `services/notification-consent.service.ts`                                                        | the favourite-back consent (granted / revoked / not now, a 30-day snooze), read the same way by every reader; the history capped at `CONSENT_HISTORY_MAX`                                                                                                                                                                                                                                                                                                                                                                                              |
| Engine             | `engine/notification-engine.service.ts`, `engine/ledger/send-ledger.ts`, `engine/promotional-cap.service.ts`, `engine/quiet-hours.ts` | one `notification_sends` row per planned promotional push: a claim with a lease, the checks at dispatch (type switch, offer facts, pickup cutoff, recipient, consent, push switch, category, quiet hours, devices), the wording and its guard, the daily cap, one dispatch to every device, retries at 1 and 5 minutes to the devices that answered "not now" (at most MAX_DISPATCHES dispatches to such a device); never again to a device that may have shown it; a row that may already have been shown ends `unknown` rather than being sent again |
| Copy               | `engine/copy/`, `engine/messages/favorite-back/`                                                                                      | the slots, the one guard (save time and send time), the default wording in en, fr and ar, the renderer, the worst cases                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Comebacks          | `engine/messages/favorite-back/episodes/`                                                                                             | every minute (`FavoriteBackComebackTask`): committed comeback stamps become `offer_comebacks` episodes, then due episodes plan their next wave (fair order, sized to the bags left, stop rules) through `NotificationEngine.plan`; one settings read per tick, none planned when it fails                                                                                                                                                                                                                                                              |
| Outcomes           | `outcomes/`                                                                                                                           | what a sent push led to, written once onto its row (`OutcomeRecorder`): the open, the order placed within 3 hours (attributed, `after_open` / `without_open`), its successful purchase once completed and paid, and its take-back on a refund, an opt-out (consent revoked, push switched off), an OS revoke or a favourite removal within 24 hours; each counted once in `notification_stats`                                                                                                                                                         |
| Settings           | `engine/settings/`, `controllers/notification-engine-admin.controller.ts`                                                             | bounds and clamp, append-only versions, the admin's one wording (A/B and the holdout are a later PR)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Data

| Collection (schema)                                                | Key fields and indexes                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notifications` (`Notification`)                                   | `userId`, `type`, `channel`, `trigger`, `status`, `isRead`; indexes `(userId, createdAt)`, `(userId, isRead, createdAt)`; TTL on `expiresAt` (0 s) **and** a blanket 30 day TTL on `createdAt`                                                                                                                                     |
| `notification_preferences`                                         | per user switches, quiet hours, `deviceTokens` (indexed), `consents` and `consentHistory`, `deviceState` (platform, OS permission and, Android only, the Offers channel with its server check time, per device), the promotional cap (`promotionalDay`, `promotionalSends`: the sends holding a place that day)                    |
| `notification_sends` (`NotificationSend`)                          | `sendKey` unique while `holdsKey` (`send_key_held`), `(nextAttemptAt, _id)` (`send_due`, the sweep's page order), `(userId, offerId)` (`send_user_offer`), `(userId, type, sentAt)` (`send_user_sent`), `orderId` unique where set (`send_order`: one push per order), TTL 90 days (`send_ttl`); the outcome fields, each set once |
| `notification_stats` (`NotificationStat`)                          | one document per Tunis day, message type, wording version and locale (`stat_key`, unique), no user id; TTL 24 months on `day` (`stat_ttl`)                                                                                                                                                                                         |
| `offer_comebacks` (`ComebackEpisode`), `notification_engine_state` | one episode per offer comeback (`episode_key`), its waves and why it stopped; the last tick that saw the favourite-back flag off                                                                                                                                                                                                   |
| `notification_engine_settings` (`NotificationEngineSettings`)      | append-only, one row per save; `version` unique; settings, the admin's wording                                                                                                                                                                                                                                                     |
| `notification_templates`                                           | `(trigger, type)`, `isActive`                                                                                                                                                                                                                                                                                                      |
| `sms_opt_out_records`                                              | per phone number opt-out state; TTL on `expiresAt`                                                                                                                                                                                                                                                                                 |
| `sms_opt_out_audit`                                                | opt-out audit trail, TTL 2 years on `timestamp`                                                                                                                                                                                                                                                                                    |

## Jobs and events

- Bull queue `notifications` (`NOTIFICATION_QUEUE`), registered here and also
  used by other modules for owed-notice jobs (`OWED_NOTICE_JOB_OPTIONS`: same
  retries, removed when finished, deterministic job id).
- Job `engine-send` (`ENGINE_SEND_JOB`,
  `engine/notification-engine.processor.ts`, concurrency 1): runs one
  `notification_sends` row; one attempt, the row retries on its own schedule.
- `@Cron` `NotificationEngineSweepTask`
  (`CronSchedule.NOTIFICATION_ENGINE_SWEEP`, every 5 minutes; lock
  `notifications.engine-sweep`): marks a row whose worker died while dispatching
  `unknown` (never resent) and queues every due row again.
- `@Cron` `FavoriteBackComebackTask` (`CronSchedule.FAVORITE_BACK_COMEBACKS`,
  every minute; lock `notifications.favorite-back-comebacks`): comeback
  discovery, then the due waves.
- Consumed by `outcomes/outcome.listener.ts`: `order.created` (every order
  placed, cash or awaiting its online payment: the attributed order),
  `order.completed` (the pickup-code confirmation or the delivery: a successful
  purchase when `PaidCompletionCheck` reads it completed and paid),
  `order.refunded` (a successful purchase taken back), `favorite.removed`,
  `notification.consent.revoked`, `notification.push.disabled`,
  `notification.device.os_denied`. The last three are emitted here, each on a
  transition only, read back from the atomic write that made it (granted to
  revoked; the master push switch true to false or the offers channel's push on
  to off; a device's OS permission granted to denied).
- Consumed: `admin.user.deleted` and `admin.user.restored`
  (`listeners/admin-user-events.listener.ts`; the deletion saves then turns off
  the person's switches, once; an erasure also deletes the person's
  `notification_sends`), and `establishment.trial.expiring_soon` and
  `establishment.trial.expired` (`listeners/trial-expiry.listener.ts`, which
  queues the notice).
- Emitted: `notification.sent`, `notification.delivered`, `notification.failed`,
  `analytics.tracked`, and the `sms.*` operational events from the SMS service.

## Rules

- **Queue first** (`NotificationService.queueNotification`): failure to enqueue
  is logged and swallowed so the caller's own action is not failed.
- **Retries** (`NotificationProcessor`): a failed send throws so Bull retries;
  the failures in `PERMANENT_NOTIFICATION_FAILURES` (preferences, no email, no
  device, push not configured, invalid target, unknown trigger) complete the job
  instead. The job id is the provider idempotency key, so a retry after an
  accepted send is dropped by the provider.
- **Preferences** (`preferences/send-preference.ts`, `sendPreferenceBlockOf`):
  one check for the legacy path, the admin routes and the engine. The type's
  master switch, then the switch of the trigger's category (`TRIGGER_CHANNEL`,
  one entry per trigger), with `CHANNEL_DEFAULTS` for any value never set. The
  account notices in `ACCOUNT_NOTICE_TRIGGERS` (security alert, establishment
  notices, user status changes, a cancelled delivery job) obey only the master
  push switch; their email and SMS always go. A trigger outside the enum is
  refused (`UNKNOWN_TRIGGER`; the admin route answers 400). A master switch off
  fails `BLOCKED_BY_PREFERENCES`, a category off `BLOCKED_BY_CATEGORY` (the
  season winner settles them as `push_disabled` and `category_off`).
- **What a person sees is what the check reads**: GET and PATCH
  `notifications/preferences` answer every settable category through
  `settableChannelsOf` (the stored booleans over `CHANNEL_DEFAULTS`). `security`
  is not a switch: it files account notices only, GET does not list it, PATCH
  refuses it. A PATCH entry may carry one, two or three of push / email / sms;
  each is written by its own path, so the others are kept (400 for an unknown
  category or switch, or a value that is not a boolean).
- **Targets**: a send reaches one `userId`, or a literal staff `email`; anything
  else is refused (`INVALID_TARGET`). The admin routes split `userIds` into one
  send per person, each through that person's switches, at most 500 sends per
  request once split (`MAX_SEND_RECIPIENTS`, else 400 `BULK_TOO_LARGE`);
  `segment` and `location` are not accepted (400). Every bulk item and the
  trigger body are validated like `/send`. Segment sends are the admin broadcast
  page's.
- **Malformed target**: a `userId` that is not an ObjectId is refused before any
  read (`INVALID_TARGET`), so a queued job does not retry it.
- **Payload**: sanitised before any channel service sees it.
- **In-app** is the stored record; the client reads it through
  `GET notifications`.
- **Muting one offer** (a favourite's `preferences.pushNotifications: false`,
  `OFFER_MUTED` in `favorite-back-recipient.check.ts`): wave planning leaves the
  person out, and a send planned before the mute ends `skipped: offer_muted`
  (counted under `skipped.offer_muted`). The favourite stays saved; a mute is
  never an opt-out or a favourite removal in the outcomes or the stats.

## Configuration

Names only, via `ConfigService`:

- Email: `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS` (both required),
  `EMAIL_FROM_NAME` (default `Too Fresh To Waste`)
- SMS: `SMS_ENABLED` (default false), `SMS_REQUIRE_PHONE_VERIFICATION` (default
  true), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`,
  `TWILIO_WEBHOOK_URL`, `SMS_RETRIEVER_HASH`, and the monitoring thresholds
  `TWILIO_AVERAGE_SMS_COST`, `TWILIO_BALANCE_CACHE_TTL_HOURS`,
  `TWILIO_ESTIMATED_HOURLY_THRESHOLD`, `TWILIO_ESTIMATED_DAILY_THRESHOLD`,
  `TWILIO_HIGH_USAGE_THRESHOLD`; opt-out tuning `sms.optOut.maxBulkSize` (1000),
  `sms.optOut.rateLimitWindow` (60000), `sms.optOut.maxRetries` (3)
- `NODE_ENV` (SMS development mode)
- `FEATURE_FAVORITE_BACK`: `"true"` sends the favourite-back push and lets the
  app ask for its consent; anything else sends nothing and never asks
- Push: `FIREBASE_SERVICE_ACCOUNT_PATH` or `FIREBASE_SERVICE_ACCOUNT`, read by
  `common/services/firebase-admin.service.ts`

## Tests

`__tests__/`: `notification-queue.spec.ts`, `owed-notice-registration.spec.ts`,
`notification-routes.spec.ts` (the app's trigger registry against the
backend's), `device-token.dto.spec.ts`; real MongoDB:
`email-recipient.integration.spec.ts`,
`notification-time-series-tunis.integration.spec.ts`,
`push-every-device.integration.spec.ts` (a push to every device, results per
device, the 10 most recent tokens, one account per token);
`listeners/admin-user-events.listener.spec.ts`;
`utils/__tests__/push-device-result.util.spec.ts`. The engine's real-MongoDB
specs: `consent-routes`, `device-state`, `consent-account-lifecycle`,
`ensure-preferences`, `send-preference-gate` (one table drives the legacy path
and the engine), `engine-admin-routes`, `promotional-cap`, `send-state-machine`,
`favorite-back-react`, and for plan 1C `favorite-back-outcomes`,
`outcome-emitters`, `send-open-route`, `notification-stats` and, under
`engine/messages/favorite-back/episodes/__tests__/`, the episodes, the waves and
the one-minute task (`*.integration.spec.ts`);
`notification-engine-registration.spec.ts`, and the unit specs under
`consent/__tests__/` and `engine/**/__tests__/`.
