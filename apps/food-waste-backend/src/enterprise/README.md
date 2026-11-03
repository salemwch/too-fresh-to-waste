# Enterprise module

The enterprise partnership form on the website: stores the inquiry and emails
the team.

## Routes

| Route (public)            | Service                           | Notes                        |
| ------------------------- | --------------------------------- | ---------------------------- |
| `POST enterprise/inquiry` | `EnterpriseService.createInquiry` | 200 with a thank-you message |

## Data

`EnterpriseInquiry` (`schemas/enterprise-inquiry.schema.ts`): `companyName`,
`email` (lower-cased), `firstName`, `lastName`, `phone` (optional, `''` when
absent, empty or `null`), `message`. Indexes on `email` and `createdAt desc`. No
retention.

## Rules

- Validation (`dto/create-enterprise-inquiry.dto.ts`): company up to 200
  characters, email up to 255, first and last name up to 100, optional phone up
  to 30 (the /companies form does not require one), optional message up to 1000.
- The team email is sent after the response, best effort; a failure is logged.
  With no phone it has no phone line and no "or call".
- Every field is escaped before it goes into the email's HTML (company, name,
  email, phone, message: `common/utils/escape-html.util.ts`), and the message
  keeps its line breaks as `<br />`. `GlobalSanitizationMiddleware` still
  sanitizes the request body first (`.claude/rules/security.md` 4). The plain
  text part and the subject carry the text as typed.

## Configuration

| Variable                  | Default                       |
| ------------------------- | ----------------------------- |
| `ENTERPRISE_NOTIFY_EMAIL` | `support@toofreshtowaste.com` |

## Noticed, not changed

- The public route has no rate limit (careers has 5 per hour per IP), so it can
  be used to fill the collection and the team inbox.
- The company name goes into the subject as typed (a subject is plain text).
