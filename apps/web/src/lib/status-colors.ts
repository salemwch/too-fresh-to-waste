/**
 * The status colours by value: the one source of Tailwind's `success`,
 * `error`, `warning` and `info` (`tailwind.config.ts` spreads this object), for
 * what paints without a class, such as the Maps API's marker fills.
 * DESIGN.md §2 and §19-E11; `raw-hex.ratchet.test.ts` allows hex here only.
 */
export const STATUS_COLORS = {
  success: '#2E7D32',
  error: '#D32F2F',
  warning: '#F57C00',
  info: '#2196F3',
} as const;
