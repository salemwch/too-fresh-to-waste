import { backfillOrderItemImpact } from './20261108-01-backfill-order-item-impact';
import type { Migration } from './migration';

/**
 * The 20261108-01 backfill again, under a new id. During that deploy the
 * version still serving kept writing order lines with no `items.impact`, after
 * the first run had already been recorded; this run fills them. Same step, so
 * a line already captured, at order time or by the first run, is never
 * replaced (`.claude/work/historical-sustainability-integrity.md`).
 */
export const backfillOrderItemImpactAgain: Migration = {
  id: '20261112-01-backfill-order-item-impact-again',
  description:
    'Capture items.impact on order lines written by the previous version during the 20261108-01 deploy',
  async up(context) {
    await backfillOrderItemImpact.up(context);
  },
};
