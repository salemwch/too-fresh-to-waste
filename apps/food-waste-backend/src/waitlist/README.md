# Waitlist module

Email lists: the global launch list (`POST waitlist/subscribe`, with a
confirmation email) and one list per city, joined from the rollout map through
`public` (`POST public/waitlist`). The city counts rank the rollout map.

## Routes

| Route (public)            | Service                     | Notes                                    |
| ------------------------- | --------------------------- | ---------------------------------------- |
| `POST waitlist/subscribe` | `WaitlistService.subscribe` | the global list; confirmation email sent |

## Data

`WaitlistEntry` (`schemas/waitlist-entry.schema.ts`): `email` (lower-cased,
trimmed), `zone` (absent on the global list), `audience` (`consumer` /
`merchant`), `source`, `notified`. Indexes: unique `(email, zone)`
(`uniq_email_zone`), `zone`, `(notified, createdAt desc)`.

## Rules

- A global sign-up looks only at rows without a zone, so a city sign-up is not
  mistaken for it and the launch email still goes out. Already subscribed:
  nothing written, nothing sent.
- A city sign-up is an upsert on `(email, zone)`: signing up again is a success,
  and the response does not say whether the address was there.
- The confirmation email is rendered from `@foodwaste/email-templates` in the
  requested language and sent after the response, best effort.
- `totalWaiting` (every row, estimated count) feeds the public impact figure;
  `countByZone` the rollout ranking.

## Noticed, not changed

- `POST waitlist/subscribe` has no rate limit (the city route has 5 per minute).
- `subscribe` reads then creates: two concurrent sign-ups of one address both
  miss the read, and the second insert's duplicate key is not absorbed as
  `joinCity`'s upsert is.

## Tests

- `waitlist/__tests__/waitlist-confirmation.integration.spec.ts`
