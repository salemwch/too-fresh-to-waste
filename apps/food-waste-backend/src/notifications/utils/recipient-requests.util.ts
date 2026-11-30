import type { ISendNotificationRequest } from '../interfaces/notification.interfaces';

/**
 * The most sends one admin request may make once split: one per person each
 * send names (`userId` and `userIds`, deduped within that send), summed over a
 * bulk request. A person named in two bulk items counts twice; an email to a
 * literal address counts once.
 */
export const MAX_SEND_RECIPIENTS = 500;

/**
 * One request per person a request names: `target.userId` and each of
 * `target.userIds`, once each, so every send goes through that person's own
 * preference check (owner, 2026-11-22). A request naming nobody by id is kept
 * as it is: a literal staff address is sent, anything else is refused by
 * `sendNotification` (`INVALID_TARGET`).
 */
export function recipientRequestsOf(request: ISendNotificationRequest): ISendNotificationRequest[] {
  const { userId, userIds, ...target } = request.target;
  // An ObjectId is the same in either case: one send per person, however it was written.
  const ids = [
    ...new Set(
      [...(userId !== undefined ? [userId] : []), ...(userIds ?? [])].map(id => id.toLowerCase()),
    ),
  ];
  if (ids.length === 0) {
    return [{ ...request, target }];
  }
  return ids.map(id => ({ ...request, target: { ...target, userId: id } }));
}
