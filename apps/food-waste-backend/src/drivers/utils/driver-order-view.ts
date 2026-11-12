/**
 * The order's handover credentials, removed from everything a driver receives.
 *
 * For a delivery the driver types the code the customer shows him at the door:
 * if he could read it, it would prove nothing. Every order in his pool used to
 * carry it, and so did accept, active and history.
 */
const HIDDEN_PICKUP_FIELDS = ['pickupCode', 'qrCode'] as const;

/**
 * The store's commission decision (`order.commission`: its balance before and
 * after, its collection round) and what this order settled of it
 * (`pricing.commissionSettled`). A store's balance is its own business (owner,
 * 2026-11-11): the driver keeps only what he acts on, `driverInstruction` and,
 * before pickup, `storePay` (what he pays the store, and this order's part
 * that goes to the store's settlement; never the balance).
 */
const HIDDEN_ORDER_FIELDS = ['commission'] as const;
const HIDDEN_PRICING_FIELDS = ['commissionSettled'] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/** Deletes `fields` from `parent[key]` when that is an object. */
const stripNested = (
  parent: Record<string, unknown>,
  key: string,
  fields: readonly string[],
): void => {
  const nested = parent[key];
  if (isPlainObject(nested)) {
    for (const field of fields) {
      delete nested[field];
    }
  }
};

/**
 * A response body as JSON would send it, minus, at any depth (one order, a
 * list, a page of them): every `pickupDetails.pickupCode` and
 * `pickupDetails.qrCode`, every `commission` and every
 * `pricing.commissionSettled`.
 *
 * Each value is first turned into what `JSON.stringify` would write for it
 * (a Mongoose document, an ObjectId and a Date all have `toJSON`), so the body
 * is otherwise exactly what the driver received before.
 */
export function toDriverView(value: unknown): unknown {
  const json =
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toJSON?: unknown }).toJSON === 'function'
      ? (value as { toJSON: () => unknown }).toJSON()
      : value;

  if (Array.isArray(json)) {
    return json.map(toDriverView);
  }
  if (!isPlainObject(json)) {
    return json;
  }

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(json)) {
    if ((HIDDEN_ORDER_FIELDS as readonly string[]).includes(key)) {
      continue;
    }
    out[key] = toDriverView(child);
  }
  stripNested(out, 'pickupDetails', HIDDEN_PICKUP_FIELDS);
  stripNested(out, 'pricing', HIDDEN_PRICING_FIELDS);
  return out;
}
