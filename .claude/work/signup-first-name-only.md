---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test && pnpm --filter @foodwaste/mobile type-check && pnpm --filter
  @foodwaste/mobile test
---

## Intent

Shorten mobile sign-up by one field: ask for the first name only. The owner
chose this on 2026-10-17 to cut sign-up time. The last name stays available
(Google fills it, Profile can add it), but nothing requires it.

## Constraints

- The backend required a last name for every non-merchant in TWO places:
  `RegisterDto.lastName` (`@ValidateIf(role !== MERCHANT)`) and
  `UsersService.create` (`LAST_NAME_REQUIRED`). Both must accept a consumer with
  no last name before the app stops sending one. When a last name IS sent, it is
  still validated (2-50 characters, sanitised).
- Stored users default `lastName` to `''` (user.schema.ts), and every display
  site already copes with an empty value: leaderboard initials fall back,
  `displayNameOf` (hero wall) prints "Salma" without an initial, `$concat` and
  `.join(' ')` take `''`.
- `UpdateUserDto.lastName` is `@IsOptional @IsString @MaxLength(100)`: clearing
  a last name in Edit Profile already works server-side.
- Never derive a name from the email: wrong names and a leak of the email's
  local part onto the public leaderboard (hero-wall already refuses `@`/digits).

## Tasks & Acceptance

- [x] Backend: `RegisterDto.lastName` optional for every role; still 2-50 when
      present. Proven by a DTO spec: consumer without last name valid, merchant
      without last name valid, consumer with a 1-char last name invalid.
- [x] Backend: `UsersService.create` no longer requires a last name. Proven over
      HTTP on a real replica set (`role-assignment.integration.spec.ts`: 201,
      stored with first name only; 400 on the old code), plus unit specs.
- [x] Backend: names joined, never `"Salma "` or "Customer" when the last name
      is empty (new-order alert, receipt, review alert); Konnect gets no empty
      `lastName` (its checkout form collects it).
- [x] Mobile: a last-name error from the server reaches the banner
      (`registerErrors`), never a field the form no longer renders.
- [x] Mobile sign-up: First name field only (full width); no `lastName` in the
      request; password personal-info check uses first name and email.
- [x] Mobile validation: `createRegisterMobileSchema` has no last name.
- [x] Mobile Edit Profile: last name optional, and checked only when the user
      changes it, so neither an empty nor an odd stored one blocks saving.
- [x] Mobile initials and display name use whichever names exist.
- [x] Gate above green; checked on the OPPO. - moved to docs/owner-checklist.md
      (2026-12-07); the gate ran at merge

## Decisions

- 2026-10-17: first name only, not "no names": the merchant sees the first name
  at pickup, emails greet by it, and the leaderboard shows it. Rejected:
  deriving names from the email (wrong, and leaks the email); asking for the
  name at first order (leaderboard and emails nameless until then).
- 2026-10-17, correction: the constraint above that "every display site already
  copes with an empty value" was wrong. The review found sites that required
  both names (merchant new-order alert, mobile initials and display name,
  PremiumPointsCard) and a second backend guard in `UsersService.create`. All
  are fixed and tested above; the original line is kept as written.

## Open questions

- None blocking. (Correction: there is no web consumer sign-up; web merchant
  sign-up sends no personal names at all.)
- Not verified: whether Konnect would have accepted `lastName: ''`. It is now
  omitted when empty, which its checkout form handles.

## Closed (2026-12-06 audit)

Code in master: `lastName?` optional in `auth/DTO/register.dto.ts`. What is left
is in `open-work-2026-11-12.md` (owner steps and code items), not here.
