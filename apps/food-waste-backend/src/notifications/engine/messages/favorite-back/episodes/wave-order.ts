/** Someone who saved the offer, as a wave weighs them. */
export interface WaveCandidate {
  /** Lowercase ObjectId hex. */
  userId: string;
  /** When they saved it; null when the favourite has no date (it then goes after those with one). */
  addedAt: Date | null;
}

const timeOr = (date: Date | null | undefined, missing: number): number =>
  date instanceof Date && !Number.isNaN(date.getTime()) ? date.getTime() : missing;

/**
 * A wave's fair order (spec "Waves"): never told about any saved offer
 * first, then the longest since their last favourite-back push
 * (`lastToldAt`, by userId), ties to the earliest saver and then the lower
 * id, so the order is the same whoever computes it. Returns a new array.
 */
export function orderCandidates<T extends WaveCandidate>(
  candidates: readonly T[],
  lastToldAt: ReadonlyMap<string, Date>,
): T[] {
  const never = Number.NEGATIVE_INFINITY;
  return [...candidates].sort(
    (a, b) =>
      timeOr(lastToldAt.get(a.userId), never) - timeOr(lastToldAt.get(b.userId), never) ||
      timeOr(a.addedAt, Number.MAX_SAFE_INTEGER) - timeOr(b.addedAt, Number.MAX_SAFE_INTEGER) ||
      // A wave's candidates are distinct people, so two ids are never equal.
      (a.userId < b.userId ? -1 : 1),
  );
}

/**
 * How many people a wave tells: `ceil(bags x peoplePerBag)`, with the bags
 * re-read for each wave. Bags or a ratio that are not a positive finite
 * number tell nobody.
 */
export function waveSize(bags: number, peoplePerBag: number): number {
  if (!Number.isFinite(bags) || !Number.isFinite(peoplePerBag) || bags <= 0 || peoplePerBag <= 0) {
    return 0;
  }
  return Math.ceil(bags * peoplePerBag);
}
