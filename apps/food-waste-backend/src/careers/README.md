# Careers module

The public careers page's application form: stores the application and emails
the team. The contract both sides build to is
[`.claude/work/careers-applications.md`](../../../../.claude/work/careers-applications.md).

## Routes

| Route (public)              | Service                | Notes                                             |
| --------------------------- | ---------------------- | ------------------------------------------------- |
| `POST careers/applications` | `CareersService.apply` | 201 `{ received: true }`; 5 per hour per IP (429) |

The route carries its own `ThrottlerGuard`: `@Throttle` is only metadata, and
the app registers no global throttler guard.

## Data

`CareerApplication` (`schemas/career-application.schema.ts`): `name`, `email`,
`phone`, `position` (`backend` / `growth` / `brand` / `frontend` / `open`),
`profileUrl`, `letter`, `locale`, `status` (`new` / `reviewed` / `archived`). A
TTL index on `createdAt` (`career_application_ttl`) deletes an application 365
days after it was received; it also serves the newest-first listing.

## Rules

- Validation (`dto/create-career-application.dto.ts`): name 2-120 characters on
  one line (it reaches the email subject), email, optional phone, a known
  position, optional `https` profile URL, a letter of 50-4000 characters,
  `consent` exactly `true`.
- Honeypot: a filled hidden `website` field gets the same 201, and nothing is
  stored, sent or logged about the applicant.
- The letter is kept as typed: it is the one field in
  `GlobalSanitizationMiddleware`'s `PLAIN_TEXT_BODY_FIELDS`
  (`.claude/rules/security.md` 4). Every field is HTML-escaped when the
  notification is built, so nothing an applicant types renders as markup.
- The team email is sent after the response, best effort: the application is
  already stored, and a send failure is logged with the application id. A
  shutdown waits for notifications still sending (`beforeApplicationShutdown`),
  within main.ts's shutdown bound.
- The team email comes from our own address and carries the applicant's email as
  Reply-To, so Reply in the mail client answers the applicant, not us.

## Configuration

| Variable               | Default                       |
| ---------------------- | ----------------------------- |
| `CAREERS_NOTIFY_EMAIL` | `contact@toofreshtowaste.com` |

## Tests

- `careers/__tests__/careers.integration.spec.ts`,
  `careers/__tests__/careers.service.spec.ts`,
  `careers/__tests__/careers.throttle.spec.ts`,
  `careers/__tests__/create-career-application.dto.spec.ts`
