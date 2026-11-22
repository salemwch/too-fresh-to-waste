/**
 * The day voting closes, for "Voting open until 30 June".
 *
 * Voting closes at `ballotClosesAt` (the season's end for seasons opened from
 * the half-year seasons on; read it through `ballotCloseInstant`), and that
 * instant is excluded. The day to name is the one holding the last instant
 * before it, on the Tunis calendar: `2027-06-30T23:00:00.000Z` (1 July, 00:00
 * in Tunis) is "30 June", never "1 July" and never the phone's own day.
 *
 * Formatting, and its fallbacks without time zone data or for a language tag
 * Intl rejects, live in `seasonDay.ts`.
 */

import { seasonLastDay } from './seasonDay';

/**
 * "30 June" (en), "30 juin" (fr), "30 يونيو" (ar) for voting that closes at
 * `closesAt` (excluded); null when it is missing or unreadable, so the card
 * shows no date rather than "Invalid Date".
 */
export function votingOpenUntilDay(
  closesAt: string | null | undefined,
  language: string,
): string | null {
  return seasonLastDay(closesAt, language, 'long');
}
