/**
 * When a catch-up sweep may take an owed item again, after queuing it
 * `sweptCount` times before now: `baseMs`, doubling with each sweep, at most
 * `maxMs`.
 *
 * A sweep reads a bounded batch. Without a per-item wait, items whose job
 * fails every time fill every batch and newer owed items are never reached
 * (L1-16). With it, an item just queued steps aside for its wait, and an item
 * never swept is read first. Nothing is dropped: the item's own window still
 * decides when it stops being owed.
 *
 * Used by `ReviewOwnerNotifier.sendOwed`. Pure, so another sweep of the same
 * shape (`SeasonWinnerNotifier.sendOwed`) can store the same two fields and
 * share it.
 */
export function nextSweepAt(sweptCount: number, now: Date, baseMs: number, maxMs: number): Date {
  // Capped before the power: past 2^30 the wait is maxMs anyway.
  const doublings = Math.min(Math.max(sweptCount, 0), 30);
  const waitMs = Math.min(maxMs, baseMs * 2 ** doublings);
  return new Date(now.getTime() + waitMs);
}
