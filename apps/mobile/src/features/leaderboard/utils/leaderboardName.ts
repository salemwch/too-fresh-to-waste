import type { Translate } from '@/i18n/translate';

import type { LeaderboardEntry } from '../types/leaderboard.types';

/**
 * The name a leaderboard row shows.
 *
 * A player who hides their name, or whose account has none, is flagged
 * `isAnonymous` by the server and shown with the app's own word for it, in the
 * reader's language. The server's `firstName` for them is the English
 * "Anonymous" (or "Unknown"), kept for app versions that predate the flag. A
 * server that predates it sends no flag, and the name it sent is shown as is.
 */
export function leaderboardName(
  entry: Pick<LeaderboardEntry, 'firstName' | 'lastName' | 'isAnonymous'>,
  t: Translate,
): { firstName: string; lastName: string } {
  if (entry.isAnonymous === true) {
    return { firstName: t('leaderboard.anonymousName', {}), lastName: '' };
  }
  return { firstName: entry.firstName, lastName: entry.lastName };
}
