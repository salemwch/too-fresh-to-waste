/**
 * Published after every write of a user's account status, whoever wrote it:
 * an administrator (`UserManagementService.updateUserStatus`), the account's
 * own email confirmation (`UsersService.verifyEmail`), a Google take-over of
 * an unverified account, closing, erasing, anonymising and restoring
 * (`UsersService`). A listener that reacts to the account's status reads the
 * account itself (`OwnerHoldListener`), so the event carries only its id and
 * events arriving out of order still leave it in line. In-process and lost
 * on a crash: anything that must converge has a catch-up behind it.
 */
export const USER_STATUS_WRITTEN_EVENT = 'user.status_written';

export class UserStatusWrittenEvent {
  constructor(public readonly userId: string) {}
}

/**
 * Published after an account's password is written (`UsersService.updatePassword`):
 * changed in the app with the current one, or reset by link. Both end every
 * session (the revocation version is bumped after it). `changedAt` is the
 * time stored as `securitySettings.lastPasswordChange`.
 */
export const USER_PASSWORD_CHANGED_EVENT = 'user.password_changed';

export class UserPasswordChangedEvent {
  constructor(
    public readonly userId: string,
    public readonly changedAt: Date,
  ) {}
}
