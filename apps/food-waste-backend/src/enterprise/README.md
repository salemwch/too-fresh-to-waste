# Enterprise module

The enterprise partnership form on the website: stores the inquiry and emails
the team.

## Routes

| Route (public)            | Service                           | Notes                        |
| ------------------------- | --------------------------------- | ---------------------------- |
| `POST enterprise/inquiry` | `EnterpriseService.createInquiry` | 200 with a thank-you message |

## Data

`EnterpriseInquiry` (`schemas/enterprise-inquiry.schema.ts`): `companyName`,
`email` (lower-cased), `firstName`, `lastName`, `phone`, `message`. Indexes on
`email` and `createdAt desc`. No retention.

## Rules

- Validation (`dto/create-enterprise-inquiry.dto.ts`): company up to 200
  characters, email up to 255, first and last name up to 100, phone up to 30,
  optional message up to 1000.
- The team email is sent after the response, best effort; a failure is logged.
- The fields reach the email's HTML as stored: the protection is
  `GlobalSanitizationMiddleware`, which sanitizes every request body
  (`.claude/rules/security.md` 4).

## Configuration

| Variable                  | Default                       |
| ------------------------- | ----------------------------- |
| `ENTERPRISE_NOTIFY_EMAIL` | `support@toofreshtowaste.com` |

## Noticed, not changed

- The public route has no rate limit (careers has 5 per hour per IP), so it can
  be used to fill the collection and the team inbox.
- The notification does not escape what it interpolates (careers does), and the
  company name goes into the subject as typed.
- No spec covers this module.
