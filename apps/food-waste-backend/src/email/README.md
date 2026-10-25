# Email module

Sends transactional email through the Resend HTTP API, and renders the account
emails (verification, welcome, password reset, Google linked, OAuth sign-in)
from the `@foodwaste/email-templates` React Email templates in the recipient's
language.

## Rules

- `EmailService.sendEmail` posts to `https://api.resend.com/emails` with a 10 s
  timeout, up to 3 attempts with 1 s / 2 s backoff on transient failures (429,
  408, 5xx, network and timeout errors). It returns `false` on failure and never
  throws: a caller that must know checks the result.
- One `Idempotency-Key` HTTP header for every attempt of a call (the caller's
  `idempotencyKey`, else a random one), so a retry after a timeout that did
  deliver is answered from Resend's record instead of sending again
  ([Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)).
  A 409 `invalid_idempotent_request` means already sent under that key (counted
  as sent); `concurrent_idempotent_requests` is retried.
- Every user-facing word comes from the templates' catalog in the user's
  language (`User.preferences.language`, English when none is stored); links,
  expiry rules and who is mailed stay in this service. A missing first name uses
  the catalog's fallback name.
- Who may be mailed is decided by the callers, e.g. auth mails only
  `MAILABLE_STATUSES` (`.claude/rules/auth-scenarios.md`).
- `RESEND_API_KEY` and `EMAIL_FROM_ADDRESS` are required: the service fails at
  construction without the key.

## Configuration

| Variable             | Default                                       |
| -------------------- | --------------------------------------------- |
| `RESEND_API_KEY`     | none (required)                               |
| `EMAIL_FROM_ADDRESS` | none (required)                               |
| `EMAIL_FROM_NAME`    | `Too Fresh To Waste`                          |
| `WEB_FRONTEND_URL`   | `http://localhost:3001` (links in the emails) |

## Noticed, not changed

- `EmailModule` registers `EmailService` twice (as `EMAIL_SERVICE_TOKEN` with
  `useClass`, and as itself), so the app holds two instances.

## Tests

- `email/__tests__/email.service.spec.ts`
- `email/__tests__/email-localization.spec.ts`
