import type { ShopTradingBlockCode } from '@foodwaste/shared';

import {
  publishingStoppedOn,
  tradingRefusal,
  type PublishGateInput,
} from '../../offers/utils/publish-gate.util';

/**
 * Where a shop stands for orders at a moment, as its staff's dashboard shows
 * it (`GET /establishments/my-establishment`, `ordersState`). Computed from
 * the functions the shop's pause and resume routes decide with
 * (`ShopPauseService`), so the switch the dashboard offers is the one the
 * server accepts:
 *
 * - a pause is written only on a shop not paused (its `ordersPause: null`
 *   filter), whatever the platform says of it;
 * - a resume needs a pause, then `assertApprovedAndTrading`, whose code is
 *   `tradingRefusal`.
 */
export interface ShopOrdersState {
  /** Why the platform keeps the shop from trading (`tradingRefusal`), or null. */
  block: ShopTradingBlockCode | null;
  /** The shop paused its own orders (`ordersPause`). */
  paused: boolean;
  /** When it paused them, or null. */
  pausedAt: Date | null;
  /** An administrator stopped its publications for today (`publishingStop`, Tunis day). */
  publishingStopped: boolean;
  /** `PATCH /establishments/:id/orders/pause` would pause it now. */
  canPause: boolean;
  /** `PATCH /establishments/:id/orders/resume` would take orders again now. */
  canResume: boolean;
}

export function shopOrdersState(store: PublishGateInput, now: Date = new Date()): ShopOrdersState {
  const block = tradingRefusal(store, now);
  const pausedAt = store.ordersPause ? store.ordersPause.at : null;
  const paused = pausedAt !== null;
  return {
    block,
    paused,
    pausedAt,
    publishingStopped: publishingStoppedOn(store, now),
    canPause: !paused,
    canResume: paused && block === null,
  };
}

/** A stored establishment as the API sends it: a document's own JSON, or a plain row. */
function plainOf<T extends object>(establishment: T): T {
  const json = (establishment as { toJSON?: () => unknown }).toJSON;
  return typeof json === 'function' ? (json.call(establishment) as T) : establishment;
}

/**
 * The establishment as `GET /establishments/my-establishment` answers it:
 * every stored field as before, plus `ordersState` at `now`, computed on each
 * answer (a trial ends and a day turns without any write).
 */
export function withOrdersState<T extends PublishGateInput>(
  establishment: T,
  now: Date,
): T & { ordersState: ShopOrdersState } {
  return { ...plainOf(establishment), ordersState: shopOrdersState(establishment, now) };
}
