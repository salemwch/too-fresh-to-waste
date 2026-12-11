/**
 * Environment Variable Validation Schema
 *
 * Validates ALL required env vars at startup using Joi.
 * App will fail fast with clear error messages if any required var is missing.
 *
 * @see https://docs.nestjs.com/techniques/configuration#schema-validation
 */

import {
  MOBILE_APP_SCHEME,
  STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH,
  SUPPORT_EMAIL,
} from '@foodwaste/shared';
import Joi from 'joi';

import { PROCESS_ROLE_VALUES, ProcessRole } from './process-role';
import {
  JWT_EXPIRES_IN_DEFAULT,
  JWT_REFRESH_EXPIRES_IN_DEFAULT,
  JWT_REFRESH_REMEMBER_ME_EXPIRES_IN_DEFAULT,
} from './token-lifetimes';
import { parseCommissionCutoff } from './commission-cutoff.util';
import { describeWeakSecret } from './weak-secrets';
import { srvConnectionRefusal } from '../database/srv-connection-guard';
import { PRODUCT_NAME } from '../common/constants/product.constant';
import { parseAccessTokenKeyPair } from '../auth/utils/access-token-keys';
import {
  MFA_DEVELOPMENT_KEY,
  describeMfaKeyDefect,
  parseMfaSecretsAtRest,
} from '../auth/utils/mfa-secret-vault';
import { KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES } from '../payments/constants/payment-timeout.constant';

/**
 * A secret that is long enough AND is not a known development literal.
 *
 * `name` is only used to build the error message; the offending value is
 * never echoed, because validation errors are logged at startup.
 */
function strongSecret(name: string): Joi.StringSchema {
  return Joi.string()
    .min(32)
    .custom((value: string, helpers) => {
      const reason = describeWeakSecret(value);
      // A dedicated code, not `any.invalid`: JWT_REFRESH_SECRET also uses
      // `.invalid(Joi.ref('JWT_SECRET'))`, and sharing one code let that
      // rule's message swallow the denylist reason.
      return reason === null ? value : helpers.error('secret.weak', { reason });
    })
    .messages({
      'secret.weak': `${name} {{#reason}}. Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`,
    });
}

/**
 * A two-step encryption key: 32 bytes of standard base64. Empty counts as
 * unset. Never echoes the value.
 */
function mfaKey(name: string): Joi.StringSchema {
  return Joi.string()
    .trim()
    .empty('')
    .custom((value: string, helpers) =>
      describeMfaKeyDefect(value) === null ? value : helpers.error('mfaKey.format'),
    )
    .messages({
      'mfaKey.format': `${name} must be 32 random bytes in base64 (44 characters ending in "="): generate one with \`openssl rand -base64 32\``,
    });
}

export const envValidationSchema = Joi.object({
  // ── Application ──────────────────────────────────────────────────────
  NODE_ENV: Joi.string()
    .valid('development', 'staging', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),

  /*
   * Which responsibilities this process carries — see `process-role.ts`.
   *
   * Validated here so a typo fails at startup rather than silently disabling
   * every scheduled job. `getProcessRole()` reads `process.env` directly and
   * falls back to `all`, so an unvalidated value would not crash; it would just
   * quietly stop payouts. Joi is what makes that unreachable.
   */
  PROCESS_ROLE: Joi.string()
    .valid(...PROCESS_ROLE_VALUES)
    .default(ProcessRole.ALL)
    .messages({
      'any.only': `PROCESS_ROLE must be one of: ${PROCESS_ROLE_VALUES.join(', ')}`,
    }),

  /*
   * PM2 cluster worker count. Not read by the app itself — `ecosystem.config.js`
   * uses it — but validated here because it multiplies MONGO_MAX_POOL_SIZE into
   * the real connection count, and getting it wrong exhausts the database.
   */
  WEB_CONCURRENCY: Joi.number().integer().min(1).default(2),

  // ── Database ─────────────────────────────────────────────────────────
  // A mongodb+srv:// string is refused while the driver is unpatched
  // (GHSA-qmhq-mh7j-xr7c, `srv-connection-guard.ts`); never echoed.
  DATABASE_URL: Joi.string()
    .required()
    .custom((value: string, helpers) => {
      const refusal = srvConnectionRefusal(value);
      return refusal === null ? value : helpers.error('database.srv', { refusal });
    })
    .messages({
      'any.required': 'DATABASE_URL is required (MongoDB connection string)',
      'database.srv': '{{#refusal}}',
    }),

  // ── Redis ────────────────────────────────────────────────────────────
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_TLS_PORT: Joi.number().port().optional(),
  REDIS_PASSWORD: Joi.string().allow('').default(''),
  REDIS_USERNAME: Joi.string().default('default'),

  // ── JWT (required — no fallback secrets allowed) ─────────────────────
  //
  // `min(32)` alone did not enforce that heading. The value in
  // docker-compose.yml is 42 characters and passed, so the gate accepted the
  // exact literal it existed to reject. `strongSecret` adds the denylist; the
  // `invalid(Joi.ref(...))` below adds the "must differ" rule that the error
  // message already claimed but nothing checked.
  JWT_SECRET: strongSecret('JWT_SECRET').required().messages({
    'any.required':
      "JWT_SECRET is required (generate with: node -e \"console.log(require('crypto').randomBytes(64).toString('hex'))\")",
    'string.min': 'JWT_SECRET must be at least 32 characters',
  }),
  JWT_REFRESH_SECRET: strongSecret('JWT_REFRESH_SECRET')
    .required()
    .invalid(Joi.ref('JWT_SECRET'))
    .messages({
      'any.required': 'JWT_REFRESH_SECRET is required and must differ from JWT_SECRET',
      'string.min': 'JWT_REFRESH_SECRET must be at least 32 characters',
      'any.invalid': 'JWT_REFRESH_SECRET must differ from JWT_SECRET',
    }),
  JWT_EXPIRES_IN: Joi.string().default(JWT_EXPIRES_IN_DEFAULT),
  /**
   * ES256 access-token key pair (audit F-07). Optional: unset keeps HS256 with
   * JWT_SECRET. Set, the pair is checked below (both present, EC P-256, and the
   * public key belongs to the private key), so a bad paste fails at boot rather
   * than at the first login. PEM, with real newlines or `
` escapes.
   * See docs/runbooks/access-token-keys.md.
   */
  JWT_ACCESS_PRIVATE_KEY: Joi.string().empty('').optional(),
  JWT_ACCESS_PUBLIC_KEY: Joi.string().empty('').optional(),
  /**
   * With the key pair set, also accept HS256 access tokens issued before it.
   * Off by default: set true only for the switch, and remove it one
   * JWT_EXPIRES_IN later. Ignored without the key pair (HS256 is then the only
   * algorithm). docs/runbooks/access-token-keys.md.
   */
  JWT_ACCEPT_LEGACY_HS256: Joi.boolean().default(false),
  /**
   * Standard (non "remember me") refresh token lifetime.
   *
   * Was '365d'. Because Joi APPLIES this default, `configService.get()` always
   * returns a value — which made the `?? '7d'` fallback in token.service.ts
   * dead code and silently gave every ordinary sign-in a token valid for a
   * year. A stolen refresh token is a bearer credential, so that was a
   * year-long account-takeover window on a token the code intended to be
   * short-lived. The cookie maxAge in auth.controller.ts already documents the
   * intent as 30 days; this now matches it.
   */
  JWT_REFRESH_EXPIRES_IN: Joi.string().default(JWT_REFRESH_EXPIRES_IN_DEFAULT),
  /**
   * "Remember me" refresh token lifetime. Longer by design — the user opted in.
   * Declared explicitly so the value is validated and discoverable rather than
   * living only as a `??` fallback inside token.service.ts.
   */
  JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: Joi.string().default(
    JWT_REFRESH_REMEMBER_ME_EXPIRES_IN_DEFAULT,
  ),

  // ── CORS ─────────────────────────────────────────────────────────────
  CORS_ORIGINS: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().required().messages({
      'any.required': 'CORS_ORIGINS is required in production (comma-separated origins)',
    }),
    otherwise: Joi.string().optional(),
  }),

  // ── Email (Resend) ───────────────────────────────────────────────────
  RESEND_API_KEY: Joi.string().required().messages({
    'any.required': 'RESEND_API_KEY is required for Resend email delivery',
  }),
  EMAIL_FROM_ADDRESS: Joi.string().email().required().messages({
    'any.required': 'EMAIL_FROM_ADDRESS is required for email delivery',
  }),
  EMAIL_FROM_NAME: Joi.string().default(PRODUCT_NAME),

  // ── URLs ─────────────────────────────────────────────────────────────
  BACKEND_URL: Joi.string().uri().required().messages({
    'any.required': 'BACKEND_URL is required for email verification links',
  }),
  FRONTEND_URL: Joi.string().required(),
  // The website: links in e-mails, and the store page takedown, which sends
  // the bearer below to it, so production never names it over plain http.
  WEB_FRONTEND_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().trim().uri({ scheme: 'https' }).allow('').optional().messages({
      'string.uriCustomScheme': 'WEB_FRONTEND_URL must be an https URL in production',
    }),
    otherwise: Joi.string().allow('').optional(),
  }),
  // Bearer for the website's /api/revalidate/store (the same value on Vercel):
  // a hidden store's public page leaves at once. Unset, no call is made and the
  // page expires within five minutes (StorePageRevalidationService). Counted
  // trimmed, as that service and the website count it.
  STORE_PAGE_REVALIDATE_SECRET: Joi.string()
    .trim()
    .empty('')
    .min(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH)
    .optional(),

  // ── Application Branding ────────────────────────────────────────────
  SUPPORT_EMAIL: Joi.string().email().default(SUPPORT_EMAIL),
  // Inbox that receives job applications from the careers page.
  CAREERS_NOTIFY_EMAIL: Joi.string().email().default('contact@toofreshtowaste.com'),
  // Shared with the web app's API_PROXY_SECRET. When both are set, the visitor
  // address the Vercel proxy forwards is trusted (ClientIpMiddleware). Unset,
  // every proxied visitor shares Vercel's address for rate limits.
  TRUSTED_PROXY_SECRET: Joi.string().min(32).allow('').optional(),
  APP_NAME: Joi.string().default('Food Waste Management'),

  // ── Redis TLS ──────────────────────────────────────────────────────
  REDIS_TLS: Joi.string().valid('true', 'false').default('false'),
  REDIS_TLS_REJECT_UNAUTHORIZED: Joi.string().valid('true', 'false').default('true'),
  REDIS_TLS_CHECK_SERVER_IDENTITY: Joi.string().valid('true', 'false').default('true'),
  REDIS_TLS_MIN_VERSION: Joi.string().default('TLSv1.2'),
  REDIS_CONNECT_TIMEOUT: Joi.number().positive().default(10000),
  REDIS_COMMAND_TIMEOUT: Joi.number().positive().default(5000),
  REDIS_MAX_RETRIES: Joi.number().integer().min(0).default(10),

  // ── Cookie ───────────────────────────────────────────────────────────
  COOKIE_SECRET: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required().messages({
      'any.required': 'COOKIE_SECRET is required in production',
    }),
    otherwise: Joi.string().optional(),
  }),

  // ── Payment ─────────────────────────────────────────────────────────
  PAYMENT_ENABLED: Joi.boolean().default(true),
  PAYMENT_ENCRYPTION_KEY: Joi.string().optional(),

  // ── Konnect Subscription Payments ──────────────────────────────────
  KONNECT_API_KEY: Joi.string().allow('').default(''),
  KONNECT_WALLET_ID: Joi.string().allow('').default(''),
  KONNECT_API_URL: Joi.string().default('https://api.preprod.konnect.network/api/v2'),
  KONNECT_WEBHOOK_URL: Joi.string().default(
    'http://localhost:3000/api/v1/subscriptions/webhook/konnect',
  ),
  KONNECT_SUBSCRIPTION_SUCCESS_URL: Joi.string().default(
    'http://localhost:3001/merchant/subscription/success',
  ),
  KONNECT_SUBSCRIPTION_FAIL_URL: Joi.string().default(
    'http://localhost:3001/merchant/subscription/failed',
  ),

  // ── Konnect Order Payments ──────────────────────────────────────────
  KONNECT_PAYMENT_TIMEOUT_MINUTES: Joi.number()
    .integer()
    .min(5)
    .max(60)
    .default(KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES),
  KONNECT_ORDER_WEBHOOK_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri({ scheme: 'https' }).required().messages({
      'any.required': 'KONNECT_ORDER_WEBHOOK_URL is required in production (HTTPS)',
    }),
    otherwise: Joi.string().default('http://localhost:3000/api/v1/payments/webhook/konnect'),
  }),
  // The app's custom scheme (Konnect's return link opens the app with it).
  MOBILE_DEEP_LINK: Joi.string().default(MOBILE_APP_SCHEME),

  // ── Privacy ──────────────────────────────────────────────────────────
  PRIVACY_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(16).required().messages({
      'any.required': 'PRIVACY_ENCRYPTION_KEY is required in production for GDPR compliance',
    }),
    otherwise: Joi.string().optional(),
  }),

  // ── Two-step secrets at rest ─────────────────────────────────────────
  // The key two-step (TOTP) secrets are encrypted and backup codes peppered
  // with (auth/utils/mfa-secret-vault.ts): 32 random bytes in base64,
  // `openssl rand -base64 32`. Development and test may leave it unset and
  // use the public development key; everywhere else it is required and that
  // key is refused. MFA_ENCRYPTION_KEY_PREVIOUS only during a rotation: the
  // key before, so values written under it still read.
  MFA_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: Joi.valid('development', 'test'),
    then: mfaKey('MFA_ENCRYPTION_KEY').optional(),
    otherwise: mfaKey('MFA_ENCRYPTION_KEY').invalid(MFA_DEVELOPMENT_KEY).required().messages({
      'any.required':
        'MFA_ENCRYPTION_KEY is required outside development and test (two-step secrets are encrypted with it): generate one with `openssl rand -base64 32`',
      'any.invalid':
        'MFA_ENCRYPTION_KEY is the public development key: generate one with `openssl rand -base64 32`',
    }),
  }),
  MFA_ENCRYPTION_KEY_PREVIOUS: mfaKey('MFA_ENCRYPTION_KEY_PREVIOUS').optional(),
  // Whether two-step secrets are written sealed and backup codes peppered
  // (`true`), or in the legacy form the version before reads (off, the
  // default). Declared so it arrives as a boolean: undeclared, "false" is a
  // truthy string (the CAPTCHA_ENABLED trap, below). Parsed by the release
  // step's own parser, so the two never read one value two ways (empty is
  // off, spaces and case do not matter). On, the release step converts what
  // is stored, from the deploy after the first one of this code (auth.md).
  MFA_SECRETS_AT_REST: Joi.any()
    .custom((value: unknown, helpers) => {
      try {
        return parseMfaSecretsAtRest(value);
      } catch {
        return helpers.error('any.invalid');
      }
    })
    .default(false)
    .messages({ 'any.invalid': 'MFA_SECRETS_AT_REST must be "true" or "false"' }),

  // ── Firebase ─────────────────────────────────────────────────────────
  //
  // Two credential sources, mirroring FirebaseAdminService.initializeFirebase:
  // a path to the service account file, or the same JSON inline. The service
  // has always accepted either (path wins when both are set), but this schema
  // required the path alone — so a container, which cannot ship a secrets file
  // and must take credentials through the environment, could not boot
  // production at all. That is what crashlooped the Render deploy: the API
  // exited on config validation, PM2 restarted it, and no port was ever bound.
  //
  // Production still requires one of them, so push notifications cannot be
  // silently unconfigured. Anything below production stays fully optional.
  FIREBASE_SERVICE_ACCOUNT_PATH: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.when('FIREBASE_SERVICE_ACCOUNT', {
      is: Joi.exist(),
      then: Joi.optional(),
      otherwise: Joi.required().messages({
        'any.required':
          'Push notifications need Firebase credentials in production: set FIREBASE_SERVICE_ACCOUNT_PATH (path to the service account file) or FIREBASE_SERVICE_ACCOUNT (the same JSON inline, which is what container platforms such as Render need).',
      }),
    }),
    otherwise: Joi.optional(),
  }),
  // Declared so the pairing above is visible in one place; allowUnknown would
  // have let it through undeclared, which is how it stayed invisible here while
  // the service supported it.
  FIREBASE_SERVICE_ACCOUNT: Joi.string().optional(),
  FIREBASE_PROJECT_ID: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().required().messages({
      'any.required': 'FIREBASE_PROJECT_ID is required in production',
    }),
    otherwise: Joi.string().optional(),
  }),

  // ── Supabase Storage ─────────────────────────────────────────────────
  SUPABASE_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri().required().messages({
      'any.required': 'SUPABASE_URL is required in production (image uploads)',
    }),
    otherwise: Joi.string().optional(),
  }),
  SUPABASE_SERVICE_ROLE_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().required().messages({
      'any.required': 'SUPABASE_SERVICE_ROLE_KEY is required in production',
    }),
    otherwise: Joi.string().optional(),
  }),
  // A PRIVATE bucket (no public URLs): personal data such as order issue
  // photos. Read only through signed URLs. It must exist in the Supabase
  // project; the backend never creates buckets.
  SUPABASE_PRIVATE_BUCKET: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .default('private-uploads'),
  // The largest file the storage service keeps, in MB, and the number every
  // FILE_TOO_LARGE message and the prize form name. Not a positive number
  // stops the boot: 0 refused every upload, and NaN let every size through.
  SUPABASE_MAX_FILE_SIZE_MB: Joi.number().positive().empty('').default(10),

  // ── SMS master switch ────────────────────────────────────────────────
  // The one flag that decides whether Twilio exists at all. When false the
  // client is never constructed, so boot does not pay for it and no SMS path
  // can reach the network. Flip to true (and supply the three TWILIO_* values
  // below) on the day SMS is wanted back.
  //
  // Defaults to false on purpose. SMS is not part of any user journey today:
  // order placement requires a phone *number* (order.service.ts), never a
  // verified one, and the checkout modal only PATCHes /users/profile.
  //
  // Replaces PHONE_VERIFICATION_ENABLED, which was declared here and set in
  // .env but read by no code at all - a flag that looked live and did nothing.
  SMS_ENABLED: Joi.boolean().default(false),

  // CAPTCHA at login. Declared so Joi coerces it: it is read as
  // configService.get<boolean>(), and undeclared, CAPTCHA_ENABLED=false
  // arrived as the string "false", which is truthy, so the flag could never be
  // turned off (the ANALYTICS_CACHE_ENABLED trap, below). Off by default: no
  // client sends a reCAPTCHA token yet, and the login check that would demand
  // one is commented out in auth.service.ts. Turning it on needs reCAPTCHA in
  // the web and mobile login forms first.
  CAPTCHA_ENABLED: Joi.boolean().default(false),

  // Minutes a driver has to deliver before the order goes back to the pool
  // (delivery-timeout job and its sweep). Declared so Joi coerces it to a
  // number; an empty value means the default rather than "release now".
  DRIVER_DELIVERY_TIMEOUT_MINUTES: Joi.number().integer().min(1).empty('').default(60),

  // The lowest Android build (Play versionCode) the API serves: below it the
  // routes that carry AppVersionGuard (sign-in, refresh, me, placing an order,
  // the handover steps) answer 426 APP_UPDATE_REQUIRED (app-config/app-build.ts).
  // 0 or empty = no minimum. Raise it only once that build is at 100% on the
  // production track, or users are told to update to a build Play does not
  // offer them yet (docs/runbooks/android-release.md). Replaces
  // MIN_APP_VERSION / LATEST_APP_VERSION, which compared version names.
  MIN_ANDROID_VERSION_CODE: Joi.number().integer().min(0).max(2100000000).empty('').default(0),

  // ── Twilio SMS ───────────────────────────────────────────────────────
  // Required in production only when SMS_ENABLED is true. Demanding them
  // unconditionally is what forced a misconfigured TWILIO_PHONE_NUMBER to stay
  // in the environment while nothing could send with it.
  TWILIO_ACCOUNT_SID: Joi.when('SMS_ENABLED', {
    is: Joi.valid(true, 'true'),
    then: Joi.when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().messages({
        'any.required': 'TWILIO_ACCOUNT_SID is required in production when SMS_ENABLED=true',
      }),
      otherwise: Joi.string().allow('').optional(),
    }),
    otherwise: Joi.string().allow('').optional(),
  }),
  TWILIO_AUTH_TOKEN: Joi.when('SMS_ENABLED', {
    is: Joi.valid(true, 'true'),
    then: Joi.when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().messages({
        'any.required': 'TWILIO_AUTH_TOKEN is required in production when SMS_ENABLED=true',
      }),
      otherwise: Joi.string().allow('').optional(),
    }),
    otherwise: Joi.string().allow('').optional(),
  }),
  TWILIO_PHONE_NUMBER: Joi.when('SMS_ENABLED', {
    is: Joi.valid(true, 'true'),
    then: Joi.when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().messages({
        'any.required': 'TWILIO_PHONE_NUMBER is required in production when SMS_ENABLED=true',
      }),
      otherwise: Joi.string().allow('').optional(),
    }),
    otherwise: Joi.string().allow('').optional(),
  }),

  // ── Sentry ───────────────────────────────────────────────────────────
  SENTRY_DSN: Joi.string().allow('').optional(), // optional — app runs without it, but errors won't be tracked

  /**
   * Analytics result caching (analytics.service.ts).
   *
   * Declared here because it is read as `configService.get<boolean>(...)`.
   * Environment variables arrive as strings, and Joi is what coerces them —
   * without an entry, setting `ANALYTICS_CACHE_ENABLED=false` yielded the
   * *string* `"false"`, which is truthy, so the flag could be set but never
   * actually turned the cache off. The `<boolean>` type argument made it look
   * safe: it asserts a type, it does not convert anything.
   */
  ANALYTICS_CACHE_ENABLED: Joi.boolean().default(true),

  // ── Delivery economics ───────────────────────────────────────────────
  //
  // Declared so Joi COERCES it to a number. It is read as
  // `configService.get<number>(...)`, but env vars arrive as strings and the
  // type argument only asserts - it converts nothing. Undeclared, a share of
  // `0.8` would arrive as the string "0.8" and multiplying by it would still
  // work while any `+` against it silently concatenated.
  //
  // Model: customer pays food + FLAT_DELIVERY_FEE on delivery orders (never on
  // pickup, and never because of the payment method). The fee splits
  // driver / platform as DRIVER_DELIVERY_EARNINGS / the remainder, so the
  // driver's share must not exceed the fee.
  // The customer fee is DISTANCE-BASED - the bands live in
  // orders/utils/delivery-fee.util.ts. This only configures how the collected
  // fee is divided between the driver and the platform.
  //
  // FLAT_DELIVERY_FEE and DRIVER_DELIVERY_EARNINGS are gone. The flat driver
  // amount was 3.00 TND, which the 2.00 TND short-distance band makes
  // impossible: the platform would have paid 1.00 out of its own margin on
  // every short trip - exactly the failure the pricing model was rewritten to
  // remove. A share cannot produce that at any fee.
  //
  // The platform's 20% is not profit. It funds fuel and vehicle support where
  // that applies, operations, payment processing, failed deliveries, support
  // and logistics overhead.
  //
  // Tips are 100% the driver's and never pass through this split. Tipping is
  // not implemented yet.
  // Default 0.8 (driver 80%, platform 20%) since 2026-09-24; mirrors
  // DEFAULT_DRIVER_SHARE in packages/shared/src/utils/deliveryFee.ts.
  // ── Commission-settlement model ──────────────────────────────────────
  // The instant the model starts applying: sales completed before it are never
  // re-accrued, sales after it all are. Money, so no default - a missing value
  // must stop a production boot rather than mean "now" or "never". The date is
  // chosen by the product owner at release; see commission-cutoff.util.ts for
  // the accepted format and .claude/work/commission-settlement-model.md.
  // Staging must behave like production: unset would silently run the legacy
  // model there (engineering review, 2026-09-26).
  // Outside production and staging it may be absent, which leaves the new model inactive.
  COMMISSION_MODEL_EFFECTIVE_AT: Joi.when('NODE_ENV', {
    is: Joi.valid('production', 'staging'),
    then: Joi.string().required(),
    // Empty is what .env.example ships with: inactive, not an error.
    otherwise: Joi.string().allow('').optional(),
  })
    .custom((value: unknown, helpers) =>
      parseCommissionCutoff(value) === null ? helpers.error('any.invalid') : value,
    )
    .messages({
      'any.required':
        'COMMISSION_MODEL_EFFECTIVE_AT is required in production and staging: the instant the commission model starts, as YYYY-MM-DDTHH:mm:ss+01:00.',
      'any.invalid':
        'COMMISSION_MODEL_EFFECTIVE_AT must be an ISO date-time with an explicit offset (Z or +01:00), and a real calendar instant.',
      'string.empty': 'COMMISSION_MODEL_EFFECTIVE_AT must not be empty.',
    }),

  DELIVERY_DRIVER_SHARE: Joi.number().min(0).max(1).default(0.8).messages({
    'number.max':
      'DELIVERY_DRIVER_SHARE is a fraction of the delivery fee, so it cannot exceed 1 - the platform would pay the driver more than it collects on every delivery.',
  }),

  // MAX_DELIVERY_KM is gone with the hard distance gate. Delivery used to be
  // rejected outright beyond 5 km; it is now available at any distance and the
  // price carries the cost instead of a cutoff.

  // ── Driver dispatch radius ───────────────────────────────────────────
  // How far from a driver's live GPS to look for unassigned delivery orders,
  // measured to the *establishment* (the pickup), in metres.
  //
  // Declared here because it was not declared anywhere: not in .env, not in
  // .env.example, not in render.yaml. It existed only as `?? 5000` inside
  // drivers.service.ts and driver-notifications.service.ts - two copies of a
  // magic number that silently defined the entire service area. Changing the
  // market meant editing code.
  //
  // **This is a dispatch limit, not a market boundary.** It answers "which
  // driver is close enough to take this job", never "do we operate here".
  // Greater Sousse runs roughly 35 km end to end (Hergla in the north to
  // Msaken in the south-west), so no single radius describes it: the number
  // that reaches Hergla also shows a Sousse driver an unpaid 30 km ride to a
  // pickup, and the fee only pays for shop → customer, not for getting to the
  // shop. 15 km covers the dense cluster - Sousse and its districts, Hammam
  // Sousse, Kantaoui, Akouda, Kalaa Sghira, Ksibet, Zaouiet, Messaadine,
  // Msaken - which is where the merchants and the drivers actually are.
  //
  // When a real boundary is needed (a second governorate, per-area pricing, or
  // pausing a town), that is the Geozone polygon's job, and this value stays
  // what it is: the physics limit inside a market someone chose to open.
  DRIVER_MAX_RADIUS_METERS: Joi.number().integer().min(500).max(100_000).default(15_000).messages({
    'number.max':
      'DRIVER_MAX_RADIUS_METERS is a dispatch radius, not a coverage map. Beyond ~100 km the unpaid ride to the pickup costs the driver more than the delivery pays; use a Geozone polygon to describe coverage instead.',
  }),
})
  .custom((env: Record<string, unknown>) => {
    // Throws a plain message for any defect in the pair; Joi reports it.
    parseAccessTokenKeyPair(
      env['JWT_ACCESS_PRIVATE_KEY'] as string | undefined,
      env['JWT_ACCESS_PUBLIC_KEY'] as string | undefined,
    );
    return env;
  })
  .options({
    // Allow additional env vars not listed above (system vars, optional config)
    allowUnknown: true,
    // Strip unknown keys from the validated object (keeps config clean)
    stripUnknown: false,
  });
