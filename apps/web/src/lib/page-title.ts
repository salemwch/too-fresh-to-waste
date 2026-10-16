/**
 * The brand every search-result title should carry when it fits.
 *
 * Deliberately not `seoConfig.siteName` ("Too Fresh To Waste Tunisia"): the
 * country costs eight characters on every title, and most titles already say
 * Tunisia or a Tunisian city.
 */
export const TITLE_BRAND = 'Too Fresh To Waste';

/**
 * Bing Webmaster Tools reports "Title too long" above 70 characters, and Google
 * truncates around the same width. Every indexable title must fit.
 */
export const MAX_TITLE_LENGTH = 70;

const SEPARATOR = ' | ';

/** Length as a reader counts it: code points, so an accented letter is one. */
export function titleLength(title: string): number {
  return [...title].length;
}

/**
 * The `<title>` for an indexable page.
 *
 * The layout's `%s | Too Fresh To Waste ...` template used to be appended to
 * every page title, including titles that already named the brand, which left
 * 57 of the 86 sitemap URLs over 70 characters and several saying "Too Fresh
 * To Waste" twice (2026-10-16). This decides the suffix per title instead:
 *
 * - a title that already names the brand is kept as written;
 * - otherwise the brand is appended when the result still fits;
 * - otherwise the title is kept bare, so the page's own words are never the
 *   part a search engine cuts off.
 *
 * Callers pass the result as `title: { absolute }` so the layout template
 * cannot add the suffix a second time.
 */
export function composePageTitle(title: string): string {
  if (title.includes(TITLE_BRAND)) return title;

  const branded = `${title}${SEPARATOR}${TITLE_BRAND}`;
  return titleLength(branded) <= MAX_TITLE_LENGTH ? branded : title;
}
