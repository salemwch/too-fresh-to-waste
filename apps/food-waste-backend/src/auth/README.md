# Auth Module

> **Status:** ✅ Production Ready **Owner:** Backend Security Team **Last
> Updated:** November 21, 2025

## Overview

The Auth module is the cornerstone of the Food Waste application's security
infrastructure. It provides enterprise-grade authentication, authorization,
session management, and multi-factor authentication (MFA) capabilities. Built on
JWT with refresh token rotation, rate limiting, and comprehensive audit logging.

---

## Responsibilities

- 🔑 **JWT Authentication** - Stateless access + refresh token pattern with
  automatic rotation
- 🔐 **Password Management** - Argon2id hashing, complexity validation, common
  password detection
- 🛡️ **Authorization (RBAC)** - Role-based access control with decorator-based
  guards
- 🔒 **Multi-Factor Authentication** - TOTP, SMS, Email, and backup codes
- 🚨 **Account Security** - Login attempt tracking, account lockout, suspicious
  activity detection
- 📊 **Session Management** - Redis-backed sessions with device tracking and
  trust management
- 🔄 **Token Refresh** - Secure token refresh with family tracking and
  revocation

---

## Architecture

### Module Structure

\`\`\` auth/ ├── controllers/ │ └── auth.controller.ts # HTTP endpoints
(/auth/\*) ├── services/ │ ├── auth.service.ts # Core authentication logic │ ├──
auth-security.service.ts # Rate limiting, lockout, suspicious activity │ ├──
password-policy.service.ts # Password validation and policy enforcement │ ├──
mfa.service.ts # Multi-factor authentication (TOTP, SMS, Email) │ ├──
token.service.ts # JWT generation, validation, rotation │ ├──
authorization.service.ts # Permission checks and RBAC logic │ ├──
captcha.service.ts # reCAPTCHA integration │ ├── admin-notification.service.ts #
Alert admins of security events │ └── password-history.service.ts # Prevent
password reuse ├── guards/ │ ├── jwt-auth.guard.ts # JWT validation guard │ ├──
roles.guard.ts # Role-based access guard │ ├── permissions.guard.ts #
Fine-grained permission guard │ ├── resource-ownership.guard.ts # Verify
resource ownership │ └── tenant-isolation.guard.ts # Multi-tenant isolation ├──
strategies/ │ └── jwt.strategie.ts # Passport JWT strategy ├── decorators/ │ ├──
public.decorator.ts # Mark endpoint as public (no auth) │ ├──
current-user.decorator.ts # Extract user from request │ ├── roles.decorator.ts #
Define required roles │ └── permissions.decorator.ts # Define required
permissions ├── DTO/ │ ├── login.dto.ts # Login request validation │ ├──
register.dto.ts # Registration request validation │ └── verify-email.dto.ts #
Email verification ├── interfaces/ │ ├── auth-tokens.interface.ts # Token
structure definitions │ └── session.interface.ts # Session-related types ├──
schemas/ │ └── permission.schema.ts # Permission storage (MongoDB) ├── seeds/ │
└── permissions.seed.ts # Default permissions ├── middleware/ │ └──
csrf-protection.middleware.ts # CSRF token validation ├── auth.module.ts #
Module definition └── README.md # This file \`\`\`

### Dependencies

**Imports:**

- `UsersModule` - User data access and management
- `CommonModule` - Logging, sanitization, config parsing
- `JwtModule` - JWT token generation and validation
- `PassportModule` - Authentication strategies
- `EmailModule` - Email verification and MFA codes
- `RedisModule` - Session storage and rate limiting

**Exports:**

- `AuthService` - Core authentication logic
- `JwtAuthGuard` - Global authentication guard
- `RolesGuard` - Role-based authorization
- `PermissionsGuard` - Fine-grained permissions
- `CurrentUserDecorator` - Extract authenticated user

**Dependency Flow:** \`\`\` AuthModule → UsersModule (user data) → CommonModule
(utilities) → EmailModule (verification emails) → RedisModule (session storage)
\`\`\`

### Database Schemas

| Schema            | Collection    | Purpose          | Key Indexes                    |
| ----------------- | ------------- | ---------------- | ------------------------------ |
| `Permission`      | `permissions` | RBAC permissions | `name` (unique), `role` (1)    |
| `User` (imported) | `users`       | User accounts    | `email` (unique), `status` (1) |

**Session Storage:** Redis (key-value, TTL-based)

---

## API Endpoints

### Base Path

\`\`\` /api/v1/auth \`\`\`

### Public Endpoints

#### POST /register

**Description:** Register a new user account

**Rate Limit:** 5 requests / 5 minutes

**Request:** \`\`\`typescript { "email": "user@example.com", "password":
"SecurePass123!", "firstName": "John", "lastName": "Doe", "phoneNumber":
"+21620123456", "role": "consumer" // or "merchant" } \`\`\`

**Response (201 Created):** \`\`\`typescript { "user": { "id": "uuid", "email":
"user@example.com", "status": "pending", "isEmailVerified": false }, "message":
"Verification email sent" } \`\`\`

**Errors:**

- `400 Bad Request` - Invalid email/password format
- `409 Conflict` - Email already exists

---

#### POST /login

**Description:** Authenticate user and receive access + refresh tokens

**Rate Limit:** 10 requests / 5 minutes

**Request:** \`\`\`typescript { "email": "user@example.com", "password":
"SecurePass123!" } \`\`\`

**Response (200 OK):** \`\`\`typescript { "accessToken": "<jwt-access-token>",
"refreshToken": "<jwt-refresh-token>", "user": { "id": "uuid", "email":
"user@example.com", "role": "consumer" } } \`\`\`

**Cookies Set:** \`\`\` access_token (HttpOnly, Secure, SameSite=Strict, 15min)
refresh_token (HttpOnly, Secure, SameSite=Strict, 7d) \`\`\`

**Errors:**

- `401 Unauthorized` - Invalid credentials
- `423 Locked` - Account locked due to failed attempts (15 min)
- `403 Forbidden` - Account not verified or disabled

---

#### POST /verify-email

**Description:** Verify email address with OTP code

**Request:** \`\`\`typescript { "email": "user@example.com", "code": "123456" }
\`\`\`

**Response (200 OK):** \`\`\`typescript { "message": "Email verified
successfully" } \`\`\`

---

#### POST /resend-verification

**Description:** Resend email verification code

**Rate Limit:** 3 requests / 10 minutes

---

#### Merchant sign-up (POST /register with `role: "merchant"`)

`phoneNumber` and `businessInfo` are required. The user and its PENDING
establishment are written in one transaction (`MerchantAccountService`); a place
an approved establishment already holds answers 409
`LOCATION_ALREADY_REGISTERED` before anything is written.

`businessInfo.locationSource` says where the business came from (shared
`ESTABLISHMENT_LOCATION_SOURCES`, stored on the establishment):

- `google_places`, or absent (a client from before the field): `googlePlaceId`
  required (400 `VALIDATION_FAILED`), checked against approved places as above.
- `manual`, a business Google Maps does not list: no `googlePlaceId` and no
  `types` (400 `VALIDATION_FAILED`, field code `VALIDATION_NOT_ALLOWED`);
  `establishmentType`, `formattedAddress` (the street line typed) and
  `addressComponents.city` (2-100 characters) required; the pin inside
  `TUNISIA_BOUNDING_BOX` (400 `LOCATION_OUTSIDE_TUNISIA`). Not compared with
  other places: the admin review shows it as added by hand. The same rules apply
  to the Google merchant sign-up below, take-over included (a manual business
  removes the pending establishment's place id).

---

#### GET /google/nonce

**Description:** A single-use nonce for Sign In With Google on the web: 32
random bytes, stored hashed in Redis for one hour, also set as the HttpOnly
`g_nonce` cookie (path `/api/v1/auth`). A Google token that carries a nonce is
accepted once, and only with the matching cookie.

**Rate Limit:** 30 requests / 10 minutes

**Response (200 OK):** `{ "nonce": "<base64url>" }`

---

#### POST /google with `signInOnly: true`

The web login page sends `signInOnly: true`: an email with no account, or only
an unverified consumer or merchant one, answers 404 `GOOGLE_ACCOUNT_NOT_FOUND`
before any write instead of creating or recovering an account. An unverified
account of any other role answers 401 `ACCOUNT_INACTIVE` first, flag or not, and
so does a Google account closed less than 30 days ago (it can still be
restored). Existing Google accounts and verified email accounts sign in as
without the flag. The mobile app omits it.

A `g_nonce` cookie sent with a token that carries no nonce is consumed all the
same: a cookie nonce is good for one attempt.

---

#### POST /google/merchant-signup

**Description:** Creates a merchant account and its PENDING establishment from a
Google ID token (nonce required) in one request. Every refusal is answered
before any write, in this order: Google sign-in or sign-up switched off,
`INVALID_PHONE`, `PHONE_ALREADY_REGISTERED` (another account holds the number
verified), `LOCATION_ALREADY_REGISTERED` (these leave the nonce usable, so the
corrected resubmit reuses the same token), then invalid token or nonce (401
`GOOGLE_TOKEN_INVALID`; verifying consumes the nonce), `GOOGLE_ACCOUNT_EXISTS`,
401 `ACCOUNT_INACTIVE` (the Google account is on an account closed less than 30
days ago), `EMAIL_ALREADY_REGISTERED`. A never-verified PENDING merchant with
the same email is taken over: its old sessions end, its name becomes the Google
owner's, and its PENDING establishment takes the new business. The take-over is
refused when that account is locked (401 `ACCOUNT_LOCKED`) or has two or more
establishments (409 `EMAIL_ALREADY_REGISTERED`). A schema refusal inside the
transaction answers 400 `VALIDATION_FAILED`, never 500. A take-over that names a
`referralCode` emits `user.referral-submitted` once (loyalty counts it as at
registration, at most once per referred identity).

**Rate Limit:** 10 requests / 10 minutes

**Request:** `{ "idToken", "phoneNumber", "businessInfo", "referralCode"? }`

**Response (200 OK):** same `data` as `POST /google`:
`{ success, user, tokens, sessionId?, deviceInfo? }`, plus the auth cookies.

---

### Protected Endpoints (Authentication Required)

#### POST /refresh

**Description:** Refresh access token using refresh token

**Headers:** \`\`\` Authorization: Bearer <refresh_token> \`\`\`

**Response (200 OK):** \`\`\`typescript { "accessToken": "new_token",
"refreshToken": "new_refresh_token" } \`\`\`

**Note:** Implements token rotation (old refresh token invalidated)

---

#### POST /logout

**Description:** Invalidate current session

**Response (200 OK):** \`\`\`typescript { "message": "Logged out successfully" }
\`\`\`

---

#### GET /profile

**Description:** Get current user profile

**Response (200 OK):** \`\`\`typescript { "id": "uuid", "email":
"user@example.com", "firstName": "John", "lastName": "Doe", "role": "consumer",
"isEmailVerified": true, "mfaEnabled": false, "createdAt":
"2025-11-21T00:00:00.000Z" } \`\`\`

---

#### POST /change-password

**Description:** Change user password (requires current password)

**Request:** \`\`\`typescript { "currentPassword": "OldPass123!", "newPassword":
"NewPass456!" } \`\`\`

**Response (200 OK):** \`\`\`typescript { "message": "Password changed
successfully" } \`\`\`

---

### MFA Endpoints

Every code a user types (sign-in, disable, new backup codes) goes through
`MfaChallengeService.verifyAccountCode`: at most 10 wrong codes per account in a
15-minute window from the first one (Redis `mfa-failures:<userId>`; the 11th
code, right or wrong, is 429 `MFA_TEMPORARILY_LOCKED` before it is checked; a
right code clears the count), then the code, then the used-code mark (150 s).
Redis down: 503. The secret, codes and QR are never logged.

#### POST /mfa/setup

**Description:** Starts turning two-step on. Re-authentication first: an account
with a password sends it (400 `CURRENT_PASSWORD_INCORRECT`); one without
(Google, Facebook, Apple) needs a session first issued less than ten minutes ago
(403 `RECENT_SIGN_IN_REQUIRED`). 409 `MFA_ALREADY_ENABLED`. Stores a pending
secret for ten minutes; a second setup replaces it. Issuer "Too Fresh To Waste".
Throttled 5 per 10 minutes.

**Request:** `{ "currentPassword"?: string }`

**Response (200 OK):**
`{ "qrCode": "data:image/png;base64,...", "otpauthUrl": "otpauth://totp/...", "manualEntryKey": "<base32>" }`

#### POST /mfa/verify-setup

**Description:** The first code from the app turns two-step on and returns ten
backup codes, once (only their hashes are kept; with `MFA_SECRETS_AT_REST` on
the secret is stored encrypted and the hashes peppered, see `auth.md`). 400
`MFA_SETUP_NOT_FOUND` (no pending setup, ten minutes old, or a pending secret
that cannot be read: start again; not counted as a wrong code), 400
`VERIFICATION_CODE_INVALID`, 409 `MFA_ALREADY_ENABLED`. Throttled 10 per 10
minutes.

**Request:** `{ "code": "123456" }` (six digits)

**Response (200 OK):** `{ "backupCodes": string[] }`

---

#### POST /mfa/verify

**Description:** The second step of a sign-in for an account with two-step
verification on. Password login and every Google route answer such an account
with `{ requiresMFA: true, mfaToken, user }`, no tokens and no cookie
(`MfaChallengeService.challengeFor`, the one gate). `mfaToken` is opaque: Redis
holds only its SHA-256 for 5 minutes, it takes 5 codes, and the first right code
spends it. A code that opened a session is refused for 150 s (its TOTP
validity). The session lasts as long as the password step asked (`rememberMe`,
kept in the challenge); a Google sign-in is never remembered. Redis down: 503
`SERVICE_UNAVAILABLE`. Staff (admin, moderator, driver, location manager) cannot
use Google at all: 403 `GOOGLE_SIGN_IN_STAFF`.

**Request:** `{ "mfaToken": "<from the sign-in>", "code": "123456" }` (6 digits
or an 8-character `[A-Z0-9]` backup code; nothing else accepted)

**Errors:** 400 `VERIFICATION_SESSION_EXPIRED` (sign in again), 400
`VERIFICATION_CODE_INVALID` (same challenge, try again), 401 account state
(`ACCOUNT_SUSPENDED` / `ACCOUNT_INACTIVE` / `ACCOUNT_LOCKED`) re-checked before
the session is issued, 429 `MFA_TEMPORARILY_LOCKED`.

---

#### POST /mfa/disable

**Description:** Turns two-step off: clears the secret, the pending setup and
the backup codes. Needs a code from the app or a backup code. 400
`VERIFICATION_CODE_INVALID`, 400 `MFA_NOT_ENABLED` (not counted), 429
`MFA_TEMPORARILY_LOCKED`. Throttled 5 per 10 minutes.

**Request:** `{ "code": "123456" }` (or an eight-character backup code)

**Response (200 OK):** `{ "isEnabled": false, "backupCodesRemaining": 0 }`

#### GET /mfa/status

**Response (200 OK):**
`{ "isEnabled": boolean, "backupCodesRemaining": number }` (a pending setup is
not on)

#### POST /mfa/backup-codes/regenerate

**Description:** Ten new backup codes, once; the old ones stop working. Same
code check and errors as disable (a backup code used here is spent).

**Request:** `{ "code": "123456" }` (or an eight-character backup code)

**Response (200 OK):** `{ "backupCodes": string[] }`

---

## Key Services

### AuthService

**Purpose:** Core authentication logic including registration, login,
verification

**Key Methods:**

\`\`\`typescript // Register new user async register(dto: RegisterDto):
Promise<RegisterResponse>

// Authenticate user async login(dto: LoginDto, ipAddress: string, userAgent:
string): Promise<AuthResponse>

// Verify email with OTP async verifyEmail(email: string, code: string):
Promise<void>

// Refresh access token async refreshTokens(refreshToken: string):
Promise<AuthTokens>

// Logout user async logout(userId: string, sessionId: string): Promise<void>

// Change password async changePassword(userId: string, oldPassword: string,
newPassword: string): Promise<void> \`\`\`

**Dependencies:**

- `UsersService` - User CRUD operations
- `JwtService` - Token generation
- `PasswordPolicyService` - Password validation
- `EmailService` - Verification emails
- `AuthSecurityService` - Rate limiting, lockout

---

### AuthSecurityService

**Purpose:** Security measures including rate limiting, account lockout, IP
blocking

**Key Methods:**

\`\`\`typescript // Record failed login attempt async recordFailedAttempt(email:
string, ipAddress: string): Promise<void>

// Check if account is locked async isAccountLocked(email: string):
Promise<boolean>

// Block IP address async blockIpAddress(ipAddress: string, duration: number):
Promise<void>

// Detect suspicious activity async detectSuspiciousActivity(userId: string):
Promise<boolean>

// Reset failed attempts async resetFailedAttempts(email: string): Promise<void>
\`\`\`

**Configuration:**

- Max login attempts: 10
- Lockout duration: 15 minutes
- IP block duration: 1 hour
- Suspicious activity threshold: 3 unique IPs

---

### PasswordPolicyService

**Purpose:** Enforce password complexity requirements and validate against
common passwords

**Key Methods:**

\`\`\`typescript // Validate password against policy async
validatePassword(password: string, personalInfo?: PersonalInfo):
Promise<ValidationResult>

// Get password requirements getPasswordRequirements(): PasswordRequirements

// Check password strength checkPasswordStrength(password: string):
StrengthResult \`\`\`

**Password Policy:**

- Min length: 12 characters
- Max length: 128 characters
- Requires: uppercase, lowercase, number, special character
- Prevents: common passwords, personal info, sequential patterns
- Entropy: zxcvbn score >= 2

---

### MfaService

**Purpose:** Multi-factor authentication setup, verification, and management

**Key Methods:**

- `startSetup(userId, sessionId, currentPassword?)` - re-authentication, pending
  secret, QR
- `confirmSetup(userId, code)` - turns it on, returns the backup codes
- `verifyTotp(userId, code)` - an app code or a backup code (spent); callers go
  through `MfaChallengeService.verifyAccountCode`
- `disable(userId)`, `regenerateBackupCodes(userId)`, `getStatus(userId)`

After a change goes through, the controller calls
`AuthService.afterMfaChange(userId, change, sessionId, correlationId)`: turning
two-step on or off ends every other session (`TokenService.endOtherFamilies`,
one write that also takes sessions in their rotation grace; the caller's stays),
and the owner gets one email in their language
(`EmailService.sendMfaChangedEmail`, in the background, only to
`MAILABLE_STATUSES`). It returns `otherSessions`, which verify-setup and disable
answer with: `ended` (at least one other session ended), `all-ended` (an access
token with no `sid`, or the sessions could not be listed: every session ended,
the caller's too, and the apps send it to sign in again) or `unchanged` (none,
or ending them failed: logged as an error, the 200 stands). The email says
"signed out" only when something was. New backup codes email but end nothing.
The "not you" way back follows `socialSignInProvider` (a missing or empty
`authProvider` is local) and links the reset page in the email's language
(`/{locale}/forgot-password`). Covered by
`__tests__/mfa-change-notice.integration.spec.ts`.

---

## Configuration

### Environment Variables

\`\`\`bash

# JWT Configuration

JWT_SECRET=your-256-bit-secret-here # Access token secret
JWT_REFRESH_SECRET=your-refresh-secret-here # Refresh token secret
JWT_EXPIRES_IN=15m # Access token TTL JWT_REFRESH_EXPIRES_IN=30d # Refresh token
TTL (standard sign-in) JWT_REFRESH_REMEMBER_ME_EXPIRES_IN=365d # Refresh token
TTL ("remember me")

# Password Policy

PASSWORD_MIN_LENGTH=12 # Minimum password length PASSWORD_MAX_LENGTH=128 #
Maximum password length

# Account Security

LOGIN_MAX_ATTEMPTS=10 # Max failed login attempts
LOGIN_LOCKOUT_DURATION=300000 # Lockout duration (15 min in ms)
IP_BLOCK_DURATION=3600000 # IP block duration (1 hour)

# MFA Configuration

MFA_APP_NAME="Food Waste App" # App name for TOTP MFA_BACKUP_CODES_COUNT=10 #
Number of backup codes

# Rate Limiting

THROTTLE_TTL=300000 # Rate limit window (5 min) THROTTLE_LIMIT=10 # Max requests
per window \`\`\`

---

## Testing

### Running Tests

\`\`\`bash

# Unit tests

pnpm test auth

# Unit tests with coverage

pnpm test:cov auth

# Integration tests

pnpm test:db auth

# Specific test file

pnpm test auth.service.spec.ts \`\`\`

### Test Coverage

| Component             | Target | Current |
| --------------------- | ------ | ------- |
| AuthService           | 85%+   | 88%     |
| AuthSecurityService   | 80%+   | 82%     |
| PasswordPolicyService | 90%+   | 92%     |
| MfaService            | 80%+   | 78%     |
| Overall               | 80%+   | 85%     |

---

## Security Considerations

### Authentication

- ✅ JWT with RS256 signing (consider migration from HS256)
- ✅ Access token: 15 minutes
- ✅ Refresh token: 7 days with rotation
- ✅ Token binding to device fingerprint (planned)

### Password Security

- ✅ Argon2id hashing (memory-hard, GPU-resistant)
- ✅ Min 12 characters with complexity requirements
- ✅ Common password dictionary (1000+ patterns)
- ✅ Personal info exclusion
- ⚠️ Password history tracking (planned)

### Rate Limiting

- ✅ Endpoint-specific throttling
- ✅ IP-based + Email-based tracking
- ✅ Progressive delays on failed attempts
- ⚠️ CAPTCHA after N attempts (planned)

### Session Management

- ✅ Redis-backed sessions with TTL
- ✅ Device tracking and trust management
- ✅ Concurrent session limiting (5 max)
- ✅ Automatic cleanup of expired sessions

---

## Error Handling

### Authentication Error Codes

| Code       | HTTP Status | Message                                   |
| ---------- | ----------- | ----------------------------------------- |
| `AUTH_001` | 400         | Invalid email format                      |
| `AUTH_002` | 400         | Password does not meet requirements       |
| `AUTH_003` | 401         | Invalid credentials                       |
| `AUTH_004` | 401         | Token expired                             |
| `AUTH_005` | 401         | Token invalid                             |
| `AUTH_006` | 403         | Email not verified                        |
| `AUTH_007` | 403         | Account disabled                          |
| `AUTH_008` | 409         | Email already exists                      |
| `AUTH_009` | 423         | Account locked (too many failed attempts) |
| `AUTH_010` | 429         | Too many requests                         |

---

## Monitoring & Logging

### Key Metrics

- **Login Success Rate:** (Successful logins / Total attempts) \* 100
- **Token Refresh Rate:** Refreshes per hour
- **Account Lockouts:** Lockouts per day
- **MFA Adoption:** Users with MFA enabled / Total users
- **Failed Login Attempts:** By IP and email

### Alerts

- 🚨 CRITICAL: Login success rate < 90%
- ⚠️ WARNING: Account lockouts > 50/hour
- ⚠️ WARNING: Failed attempts > 100/hour from single IP

---

## Related Modules

| Module           | Relationship | Purpose                    |
| ---------------- | ------------ | -------------------------- |
| `UsersModule`    | Imports      | User data access           |
| `CommonModule`   | Imports      | Shared utilities           |
| `EmailModule`    | Imports      | Send verification emails   |
| `RedisModule`    | Imports      | Session storage            |
| `OrdersModule`   | Imported by  | Protects order endpoints   |
| `PaymentsModule` | Imported by  | Protects payment endpoints |

---

## Migration Guides

### Migrating to Unified SessionManagementService (v2.0)

> **Removed 2026-10-13.** `SessionManagementService` and its Redis device
> records are gone. Sessions are refresh-token families
> (`TokenService.listLiveSessions`, `AuthService.terminateSession`); suspending,
> blocking or deleting an account revokes them in `AdminUserEventsListener`. See
> `.claude/work/session-revocation-resilience.md`.

**Breaking Change:** SessionManagementService moved from `auth/services/` to
`common/security/`

**Migration Steps:**

1. Update imports: \`\`\`typescript // Old import { SessionManagementService }
   from './services/session-management.service';

// New import { SessionManagementService } from
'../common/security/session-management.service'; \`\`\`

2. Update auth.module.ts: \`\`\`typescript // Remove SessionManagementService
   from providers // Import from CommonModule instead @Module({ imports:
   [CommonModule], // SessionManagementService now available via CommonModule })
   \`\`\`

3. Run tests: `pnpm test auth`

---

## Owners & Support

### Primary Owner

**Team:** Backend Security Team **Contact:** security@foodwaste.com **Slack:**
#security-team

### On-Call

See [PagerDuty Schedule](https://pagerduty.com/schedules/auth)

---

## Additional Resources

- [JWT Best Practices](https://datatracker.ietf.org/doc/html/rfc8725)
- [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [Argon2 Specification](https://github.com/P-H-C/phc-winner-argon2)
- [NIST Password Guidelines](https://pages.nist.gov/800-63-3/sp800-63b.html)

---

**Last Reviewed:** November 21, 2025 **Next Review Due:** February 21, 2026
