/**
 * The order's handover credentials, removed from everything a driver receives.
 *
 * For a delivery the driver types the code the customer shows him at the door:
 * if he could read it, it would prove nothing. Every order in his pool used to
 * carry it, and so did accept, active and history.
 */
const HIDDEN_PICKUP_FIELDS = ['pickupCode', 'qrCode'] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/**
 * A response body as JSON would send it, minus every `pickupDetails.pickupCode`
 * and `pickupDetails.qrCode`, at any depth (one order, a list, a page of them).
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
    out[key] = toDriverView(child);
  }
  const pickupDetails = out['pickupDetails'];
  if (isPlainObject(pickupDetails)) {
    for (const field of HIDDEN_PICKUP_FIELDS) {
      delete pickupDetails[field];
    }
  }
  return out;
}
