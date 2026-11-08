/**
 * Numbers as Arabic and Persian keyboards type them. Arabic-Indic (٠-٩,
 * U+0660..) and extended Arabic-Indic (۰-۹, U+06F0..) digits, each with the
 * ASCII digit it stands for. The one table for every app and the backend's
 * aggregations, which cannot call a function.
 */
export const ARABIC_DIGIT_PAIRS: ReadonlyArray<readonly [string, string]> = Object.freeze(
  [0x0660, 0x06f0].flatMap(zero =>
    Array.from({ length: 10 }, (_, d) => [String.fromCharCode(zero + d), String(d)] as const),
  ),
);

/** Decimal marks read as `.`: the comma (French) and the Arabic `٫` (U+066B). */
export const DECIMAL_MARKS: readonly string[] = Object.freeze([',', '٫']);

const ASCII_OF: ReadonlyMap<string, string> = new Map(ARABIC_DIGIT_PAIRS);

/** Arabic-Indic digits to ASCII; everything else kept. */
export function toAsciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/gu, ch => ASCII_OF.get(ch) ?? ch);
}

/**
 * A typed number read as ASCII: the digits through `toAsciiDigits`, and a
 * comma or `٫` as `.`. Nothing else is changed, so the caller's own pattern
 * still decides what is a valid number.
 */
export function toAsciiNumber(text: string): string {
  return toAsciiDigits(text).replace(/[,٫]/gu, '.');
}
