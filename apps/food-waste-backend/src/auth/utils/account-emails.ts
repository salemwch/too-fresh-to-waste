import type { AccountNotice } from '@foodwaste/email-templates';
import type { Logger } from '@nestjs/common';

import type { EmailService } from '../../email/email.service';
import { ACCOUNT_RESTORE_WINDOW_MS } from '../../users/utils/account-anonymization.util';
import type { UsersService } from '../../users/user.service';
import { MAILABLE_STATUSES } from '../constants/mailable-statuses.constant';

/**
 * The account emails sent after something already happened to the account
 * (`.claude/work/account-emails.md`). Each runs in the background and never
 * throws: the action is saved, so a mail failure must not read as it failing.
 * Each failure is logged with the account id, never the address.
 */

type AccountReader = Pick<UsersService, 'findOne' | 'claimWelcomeEmail'>;
type AccountMailer = Pick<
  EmailService,
  'sendAccountNoticeEmail' | 'sendAccountClosedEmail' | 'sendWelcomeEmail'
>;
type ErrorLogger = Pick<Logger, 'error' | 'warn'>;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last whole day support can restore an account closed at `closedAt`:
 * the day before the window ends, so "before the end of" that day is always
 * inside it (`UsersService.restore` refuses from `closedAt + window`).
 */
export function restoreDeadline(closedAt: Date): Date {
  return new Date(closedAt.getTime() + ACCOUNT_RESTORE_WINDOW_MS - ONE_DAY_MS);
}

function runInBackground(
  logger: ErrorLogger,
  kind: string,
  userId: string,
  sending: () => Promise<boolean | undefined>,
): void {
  void sending()
    .then(sent => {
      if (sent === false) {
        logger.error(`Failed to send ${kind} email`, { userId });
      }
    })
    .catch((error: unknown) => {
      logger.error(`Failed to send ${kind} email`, {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

/**
 * Password changed, too many wrong passwords: only to an account in
 * MAILABLE_STATUSES, read when the email is sent. Restored: whatever the
 * status it was restored to, since the notice is about that change.
 */
export function sendAccountNoticeInBackground(
  deps: { users: AccountReader; email: AccountMailer; logger: ErrorLogger },
  userId: string,
  notice: AccountNotice,
  at: Date,
  signedOut: boolean,
): void {
  runInBackground(deps.logger, notice, userId, async () => {
    const user = await deps.users.findOne(userId, notice === 'restored');
    if (notice !== 'restored' && !MAILABLE_STATUSES.has(user.status)) {
      deps.logger.warn(`No ${notice} email for an inactive account`, {
        userId,
        status: user.status,
      });
      return undefined;
    }
    const sent = await deps.email.sendAccountNoticeEmail(user, notice, at, signedOut);
    return sent;
  });
}

/** The account was closed: sent to the closed account, which it is about. */
export function sendAccountClosedInBackground(
  deps: { users: AccountReader; email: AccountMailer; logger: ErrorLogger },
  userId: string,
  fallbackClosedAt: Date,
): void {
  runInBackground(deps.logger, 'account closed', userId, async () => {
    const user = await deps.users.findOne(userId, true);
    if (user.isAnonymized === true) {
      // Erased since: no address left to write to.
      return undefined;
    }
    const closedAt = user.deletedAt ?? fallbackClosedAt;
    const sent = await deps.email.sendAccountClosedEmail(user, closedAt, restoreDeadline(closedAt));
    return sent;
  });
}

/**
 * The welcome, once per account: claimed first (`claimWelcomeEmail`), so a
 * second path or replica finds it taken and sends nothing. A failed send is
 * not retried: at most one welcome, never two.
 */
export function sendWelcomeInBackground(
  deps: { users: AccountReader; email: AccountMailer; logger: ErrorLogger },
  userId: string,
): void {
  runInBackground(deps.logger, 'welcome', userId, async () => {
    const user = await deps.users.claimWelcomeEmail(userId);
    if (user === null) {
      return undefined;
    }
    const sent = await deps.email.sendWelcomeEmail(user);
    return sent;
  });
}
