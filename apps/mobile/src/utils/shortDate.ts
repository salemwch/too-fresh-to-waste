const SHORT_DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };

/**
 * "26 Oct" in the reader's language, or null when the date is missing or does
 * not parse (`new Date('x')` is Invalid Date, which would print "Invalid Date").
 */
export function shortDate(iso: string | null | undefined, language: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(language, SHORT_DATE);
}
