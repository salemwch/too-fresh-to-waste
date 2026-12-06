/**
 * The stepper's next value: one step from the number in the box, kept inside
 * `min`..`max`. A box that holds no whole number starts again at `min`.
 */
export function stepQuantity(text: string, delta: number, min: number, max: number): string {
  const trimmed = text.trim();
  const current = Number(trimmed);
  if (trimmed === '' || !Number.isInteger(current)) return String(min);
  return String(Math.min(max, Math.max(min, current + delta)));
}
