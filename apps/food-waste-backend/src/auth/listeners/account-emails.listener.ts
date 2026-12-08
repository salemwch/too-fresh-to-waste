import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import {
  USER_PASSWORD_CHANGED_EVENT,
  UserPasswordChangedEvent,
} from '../../common/events/user-status.events';
import { EmailService } from '../../email/email.service';
import { UsersService } from '../../users/user.service';
import {
  sendAccountClosedInBackground,
  sendAccountNoticeInBackground,
} from '../utils/account-emails';

/**
 * The owner's emails for what `UsersService` did to the account: its password
 * changed (in the app or by a reset link, both of which end every session),
 * closed (restorable for 30 days) or restored. Each event is published once
 * per change: a password write, a closure that changed the row (a second
 * close publishes nothing), a restore that changed it. An erasure
 * (`hardDelete`) is not a closure notice: the address is already gone.
 *
 * Never throws: each email is sent in the background (`account-emails.ts`).
 */
@Injectable()
export class AccountEmailsListener {
  private readonly logger = new Logger(AccountEmailsListener.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly emailService: EmailService,
  ) {}

  private get deps() {
    return { users: this.usersService, email: this.emailService, logger: this.logger };
  }

  @OnEvent(USER_PASSWORD_CHANGED_EVENT)
  handlePasswordChanged(event: UserPasswordChangedEvent): void {
    sendAccountNoticeInBackground(
      this.deps,
      event.userId,
      'password-changed',
      event.changedAt,
      true,
    );
  }

  @OnEvent('admin.user.deleted')
  handleAccountClosed(event: AdminUserDeletedEvent): void {
    if (event.hardDelete) {
      return;
    }
    sendAccountClosedInBackground(this.deps, event.userId, event.timestamp);
  }

  @OnEvent('admin.user.restored')
  handleAccountRestored(event: AdminUserRestoredEvent): void {
    sendAccountNoticeInBackground(this.deps, event.userId, 'restored', event.timestamp, false);
  }
}
