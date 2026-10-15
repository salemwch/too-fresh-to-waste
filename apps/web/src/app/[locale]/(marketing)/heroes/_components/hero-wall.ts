import type { PublicHero } from '@/types/public';

import { IMAGE_REMOTE_PATTERNS } from '../../../../../../image-remote-patterns';

/**
 * The wall's four tabs, in the mockup's order: everyone by rank, the top
 * contributors, the newest arrivals, and one city at a time.
 */
export const HERO_VIEWS = ['all', 'top', 'newest', 'city'] as const;
export type HeroView = (typeof HERO_VIEWS)[number];

/** How many people "Top contributeurs" shows. */
export const TOP_CONTRIBUTORS = 10;

/** Above this many cities the filter becomes a select (DESIGN.md §14.2). */
export const MAX_CITY_CHIPS = 8;

/** Frozen so callers can default to it without allocating per render. */
export const NO_HEROES: readonly PublicHero[] = Object.freeze([]);

export interface CityOption {
  city: string;
  count: number;
}

/**
 * Cities present on the wall, most heroes first, then by name. Heroes with no
 * known city are left out, so no option can match nobody: the city tab has no
 * "nothing matched" state by construction.
 */
export function citiesOf(heroes: readonly PublicHero[], locale: string): CityOption[] {
  const counts = new Map<string, number>();
  for (const hero of heroes) {
    if (hero.city) counts.set(hero.city, (counts.get(hero.city) ?? 0) + 1);
  }
  return [...counts]
    .map(([city, count]) => ({ city, count }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, locale));
}

/**
 * The heroes to draw for one tab. Never mutates the cached list.
 *
 * - `all`: the server's ranking.
 * - `top`: the first `TOP_CONTRIBUTORS` of that ranking.
 * - `newest`: latest arrivals first. Two who joined the same day keep their
 *   rank order: the list is in rank order before this sort, and
 *   `Array.prototype.sort` is stable.
 * - `city`: one city, by rank.
 */
export function heroesForView(
  heroes: readonly PublicHero[],
  view: HeroView,
  city: string,
): PublicHero[] {
  const byRank = [...heroes].sort((a, b) => a.rank - b.rank);
  if (view === 'top') return byRank.slice(0, TOP_CONTRIBUTORS);
  if (view === 'city') return byRank.filter(h => h.city === city);
  if (view === 'newest') return byRank.sort((a, b) => b.heroSince.localeCompare(a.heroSince));
  return byRank;
}

/**
 * The rank badge alternates gold and teal down the wall, as the owner's mockup
 * draws it (DESIGN.md §19-E36): odd ranks gold, even ranks teal.
 */
export function rankBadgeTone(rank: number): 'gold' | 'teal' {
  return rank % 2 === 1 ? 'gold' : 'teal';
}

/** `*.` is exactly one label, `**.` any number, anything else an exact host. */
function hostMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith('**.')) return host.endsWith(pattern.slice(2));
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1);
    return (
      host.endsWith(suffix) &&
      !host.slice(0, -suffix.length).includes('.') &&
      host.length > suffix.length
    );
  }
  return host === pattern;
}

/** No pathname means any path; a trailing `/**` means anything under it. */
function pathMatches(pattern: string | undefined, path: string): boolean {
  if (pattern === undefined) return true;
  if (pattern.endsWith('/**')) return path.startsWith(pattern.slice(0, -2));
  return path === pattern;
}

/**
 * Whether `next/image` may optimise this URL: the same `IMAGE_REMOTE_PATTERNS`
 * that `next.config.js` hands to `images.remotePatterns`, so the two cannot
 * disagree. A URL outside it would make the optimiser answer 400, so the card
 * shows the person's initial instead of a broken image.
 */
export function isOptimisablePhoto(url: string | null): url is string {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return IMAGE_REMOTE_PATTERNS.some(
    pattern =>
      parsed.protocol === `${pattern.protocol}:` &&
      hostMatches(pattern.hostname, parsed.hostname) &&
      pathMatches(pattern.pathname, parsed.pathname),
  );
}

/** The first letter of the name, whole even when it is not a single UTF-16 unit. */
export function initialOf(displayName: string, locale: string): string {
  const first = Array.from(displayName.trim())[0] ?? '';
  return first.toLocaleUpperCase(locale);
}
