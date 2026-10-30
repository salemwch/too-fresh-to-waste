/**
 * Formatting utilities — shared across mobile and web.
 * Pure functions, no platform-specific dependencies.
 */

/**
 * Format a numeric amount as a currency string using the runtime locale.
 * Defaults to TND (Tunisian Dinar). Pass a locale to override.
 *
 * @example formatCurrency(12.5)               // "TND 12.500" (browser default locale)
 * @example formatCurrency(12.5, 'EUR', 'fr-FR') // "12,50 €"
 * @example formatCurrency(12.5, 'TND', 'ar-TN') // "١٢٫٥٠٠ د.ت."
 */
export function formatCurrency(amount: number, currency = 'TND', locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
  }).format(amount);
}

/**
 * An offer price exactly as the offer screen prints it: two decimals, a space,
 * the currency code ("7.00 TND"). No grouping and no locale: the same string in
 * every language, so a push and the screen it opens never disagree.
 */
export function formatOfferPrice(amount: number, currency: string): string {
  return `${amount.toFixed(2)} ${currency}`;
}
