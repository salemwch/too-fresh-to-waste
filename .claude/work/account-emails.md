---
status: ready-for-dev
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:db:local <the account-email specs>
---

## Intent

The owner asked (2026-12-07, `close-open-work.md`) for the account emails that
were never built: a welcome email, and the security notices for a password
change, a locked account, a closed account (deletion requested) and a restored
one. Each tells the account's owner what happened, when (Tunis time), and what
to do if it was not them. Two-step on / off is already sent
(`EmailService.sendMfaChangedEmail`) and is the model for the security ones.

## Constraints

- One sender per email in `email/email.service.ts`, a React template beside the
  others, copy in `emailMessages` en / fr / ar, a plain-text part
  (`plainTextEmail`), as every existing email.
- Never to a disabled account (`MAILABLE_STATUSES`), except the closure and
  restore notices, which are about that state.
- No code, token, secret or IP address in any email. Recovery path by account
  kind as the two-step email does it (`mfaRecoveryFor`): a local account resets
  its password, a Google / Facebook / Apple one secures its provider.
- At most once per event (a compare-and-set stamp where a retry or a second
  replica could send twice), and a failed send never fails the action itself
  (the password is still changed, the account still closed).
- Tested over HTTP against a real MongoDB, red on the current code, the send
  captured at the `EmailService` boundary.

## Triggers (read in the code, 2026-12-07)

| Email            | Sent when                                                                                            | Code                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Welcome          | the account becomes usable: email verified (local), or created verified by Google / Facebook / Apple | `AuthService.verifyEmailByToken`; the social sign-up paths (`google-auth.service.ts` and the others). `sendWelcomeEmail` exists and nothing calls it |
| Password changed | a password is changed, reset by link, or first set on a social account                               | `UsersService.updatePassword` (`user.service.ts:1057`), `AuthService.resetPassword` (`auth.service.ts:1003`)                                         |
| Account closed   | the owner closes the account (restorable for 30 days)                                                | `UsersService.softDelete` (`user.service.ts:1523`)                                                                                                   |
| Account restored | an administrator or the owner restores it                                                            | `UsersService.restore` (`user.service.ts:1736`)                                                                                                      |
| Account locked   | open question below                                                                                  | -                                                                                                                                                    |

## Tasks & Acceptance

- [ ] Welcome: once per account (stamp `welcomeEmailSentAt`), en / fr / ar, for
      every `authProvider`; not for an account an admin creates (staff).
- [ ] Password changed: change, reset and first linked password; the time, and
      the recovery path for the account kind.
- [ ] Account closed: the date it can be restored until, how to restore.
- [ ] Account restored: who restored it is not named; how to secure it.
- [ ] Account locked: after the owner's answer.
- [ ] `close-open-work.md` item ticked.

## Decisions

## Open questions

- Blocking for the locked email only: what "account locked" means. Nothing
  writes `accountLockedUntil` (read in `auth.service.ts:543`, `:672` and
  `google-auth.service.ts:551`; legacy). Two locks exist:
  1. Re-authentication lock (`REAUTH_TEMPORARILY_LOCKED`): ten wrong passwords
     on the account in 15 minutes, by someone already signed in to it (delete
     account, sign out devices, turn two-step on). A strong sign a session was
     taken. Recommended: email this one, once per lock.
  2. Sign-in limit (`LOGIN_TEMPORARILY_BLOCKED`): ten failures for one address
     from one IP. Anyone can cause it for any address, so an email each time is
     a way to flood someone's inbox; if wanted, at most once a day.
