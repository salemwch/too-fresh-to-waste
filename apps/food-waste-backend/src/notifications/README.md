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

| Route                                        | Guard            | Service method                                                        | Notes                                          |
| -------------------------------------------- | ---------------- | --------------------------------------------------------------------- | ---------------------------------------------- |
| `POST notifications/send`                    | admin            | `NotificationService.sendNotification`                                | inline send, returns the outcome               |
| `POST notifications/send/bulk`               | admin            | `NotificationService.sendBulkNotification`                            | counts of successes and failures               |
| `POST notifications/trigger/:trigger`        | admin            | `NotificationService.sendTriggeredNotification`                       | renders the trigger's templates                |
| `GET notifications`                          | signed in        | `getUserNotifications`                                                | the caller's notifications, paged              |
| `GET notifications/unread/count`             | signed in        | `getUnreadCount`                                                      |                                                |
| `PATCH notifications/:id/read`               | signed in        | `markAsRead`                                                          | scoped to the caller                           |
| `PATCH notifications/read/all`               | signed in        | `markAllAsRead`                                                       |                                                |
| `GET` / `PATCH notifications/preferences`    | signed in        | `NotificationPreferencesService.getPreferences` / `updatePreferences` | channel switches, quiet hours, saved locations |
| `POST` / `DELETE notifications/device-token` | signed in        | `NotificationPreferencesService.addDeviceToken` / `removeDeviceToken` | one FCM token per call                         |
| `GET notifications/stats`                    | `AdminOnlyGuard` | `getNotificationStats`                                                | admin only                                     |

## Delivery

| Sub-area           | Where                                                                                              | What it does                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types and channels | `types/notification.types.ts`                                                                      | `NotificationType` (`push`, `email`, `sms`, `in_app`), `NotificationChannel` (the preference groups), `NotificationTrigger` (every message kind), status, priority                                                                                                                                                                                                                                                             |
| Dispatch           | `services/notification.service.ts`                                                                 | sanitises the request, checks preferences, saves the record, calls the channel service, updates status, emits `notification.sent`                                                                                                                                                                                                                                                                                              |
| Queue              | `notifications.constants.ts`, `processors/notification.processor.ts`                               | queue `notifications`, job `send-notification`; 5 attempts, exponential backoff from 2 s                                                                                                                                                                                                                                                                                                                                       |
| Push               | `services/push-notification.service.ts`                                                            | FCM through the Firebase Admin SDK, to every device the user registered (the 10 most recent; a token stored twice counts once), with one account per token (registering a token releases it from every other user) and dead tokens pruned. `dispatch` answers per device (`DeviceDispatchResult`), `send` keeps the legacy single result: a success when any device accepted. No device token or no SDK is a permanent failure |
| Email              | `services/email-notification.service.ts`                                                           | Resend over HTTP; mails the account's own address and language; skips `DELETED` and `ANONYMIZED`                                                                                                                                                                                                                                                                                                                               |
| SMS                | `services/sms-notification.service.ts`, `phone-validator.service.ts`, `opt-out-manager.service.ts` | Twilio, with opt-out records and cost and balance monitoring                                                                                                                                                                                                                                                                                                                                                                   |
| Templates and copy | `services/template.service.ts`, `i18n/notification-copy.ts`                                        | stored templates per trigger; account and establishment notices in en, fr, ar from `User.preferences.language`                                                                                                                                                                                                                                                                                                                 |
| Preferences        | `services/notification-preferences.service.ts`                                                     | channel switches, quiet hours (overnight ranges, validated IANA zone), device tokens, saved locations                                                                                                                                                                                                                                                                                                                          |
| Analytics          | `services/notification-analytics.service.ts`                                                       | consumes `notification.sent`, `.delivered`, `.opened`, `.clicked`                                                                                                                                                                                                                                                                                                                                                              |

## Data

| Collection (schema)              | Key fields and indexes                                                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notifications` (`Notification`) | `userId`, `type`, `channel`, `trigger`, `status`, `isRead`; indexes `(userId, createdAt)`, `(userId, isRead, createdAt)`; TTL on `expiresAt` (0 s) **and** a blanket 30 day TTL on `createdAt` |
| `notification_preferences`       | per user switches, quiet hours, `deviceTokens` (indexed)                                                                                                                                       |
| `notification_templates`         | `(trigger, type)`, `isActive`                                                                                                                                                                  |
| `sms_opt_out_records`            | per phone number opt-out state; TTL on `expiresAt`                                                                                                                                             |
| `sms_opt_out_audit`              | opt-out audit trail, TTL 2 years on `timestamp`                                                                                                                                                |

## Jobs and events

- Bull queue `notifications` (`NOTIFICATION_QUEUE`), registered here and also
  used by other modules for owed-notice jobs (`OWED_NOTICE_JOB_OPTIONS`: same
  retries, removed when finished, deterministic job id).
- No `@Cron`.
- Consumed: `admin.user.deleted` and `admin.user.restored`
  (`listeners/admin-user-events.listener.ts`; the deletion saves then turns off
  the person's switches, once), and `establishment.trial.expiring_soon` and
  `establishment.trial.expired` (`listeners/trial-expiry.listener.ts`, which
  queues the notice).
- Emitted: `notification.sent`, `notification.delivered`, `notification.failed`,
  `analytics.tracked`, and the `sms.*` operational events from the SMS service.

## Rules

- **Queue first** (`NotificationService.queueNotification`): failure to enqueue
  is logged and swallowed so the caller's own action is not failed.
- **Retries** (`NotificationProcessor`): a failed send throws so Bull retries;
  the failures in `PERMANENT_NOTIFICATION_FAILURES` (preferences, no email, no
  device, push not configured, invalid target) complete the job instead. The job
  id is the provider idempotency key, so a retry after an accepted send is
  dropped by the provider.
- **Preferences** (`checkUserPreferences`): follow the user's switches, except
  the account notices in `ACCOUNT_NOTICE_TRIGGERS` (security alert,
  establishment approval, rejection, status change and trial notices, user
  status changes), which are always sent.
- **Malformed target**: a `userId` that is not an ObjectId is refused before any
  read (`INVALID_TARGET`), so a queued job does not retry it.
- **Payload**: sanitised before any channel service sees it.
- **In-app** is the stored record; the client reads it through
  `GET notifications`.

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
`utils/__tests__/push-device-result.util.spec.ts`.
