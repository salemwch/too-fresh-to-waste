import { DonationPoolStatus, type DonationStats } from '@foodwaste/shared';

/**
 * Whether the pool `GET /donations/stats` shows is the one taking donations
 * today. The pool never ends (owner, 2026-11-18): a funded goal opens the
 * next and the last opens the next round, so the shown pool is `active`
 * except one stored before the endless rounds and left `season_complete`,
 * which the next donation continues. That one is not running: no "Active"
 * pill, no "current campaign", no "together" total this order joined.
 */
export const isPoolRunning = (stats: Pick<DonationStats, 'status'>): boolean =>
  stats.status === DonationPoolStatus.ACTIVE;
