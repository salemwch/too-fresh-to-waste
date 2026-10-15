/**
 * A stat value split around its number, so a counter can animate the number
 * and keep the words: "5,25 kg" -> 5.25 with a comma mark and " kg" after.
 *
 * The decimal mark is read, not assumed: French writes "5,25" and English
 * "5.25". The old counter stripped everything but digits and dots, so the
 * French figure counted up to "525, kg" (2026-10-15).
 */
export interface Figure {
  value: number;
  decimals: number;
  mark: '.' | ',';
  before: string;
  after: string;
}

export function parseFigure(text: string): Figure | null {
  const match = /(\d+)(?:([.,])(\d+))?/.exec(text);
  if (!match) return null;
  const [whole, integer, mark, fraction] = match;
  return {
    value: Number(`${integer}.${fraction ?? '0'}`),
    decimals: fraction?.length ?? 0,
    mark: mark === ',' ? ',' : '.',
    before: text.slice(0, match.index),
    after: text.slice(match.index + whole.length),
  };
}

/** The figure at `value`, written the way the original was. */
export function formatFigure(figure: Figure, value: number): string {
  const number = value.toFixed(figure.decimals).replace('.', figure.mark);
  return `${figure.before}${number}${figure.after}`;
}
