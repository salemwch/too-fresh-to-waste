import slugify from 'slugify';
import type { Types } from 'mongoose';

/** Long enough for a name and a city, short enough to print on a sticker. */
export const PUBLIC_SLUG_MAX_LENGTH = 60;

/**
 * One store per public address. Partial, never sparse alongside it: only
 * stores that have claimed one are indexed, and a claim that loses a race
 * gets E11000 and tries the next candidate. Declared on the schema and built
 * by the `public-store-identity` release step before it claims, from this one
 * definition.
 */
export const PUBLIC_SLUG_INDEX = {
  key: { publicSlug: 1 },
  options: {
    unique: true,
    name: 'public_slug_unique',
    partialFilterExpression: { publicSlug: { $type: 'string' } },
  },
} as const;

/**
 * Whether a string can be a store's address at all: what the claim writes
 * (lower-case ascii words joined by single hyphens, at most
 * {@link PUBLIC_SLUG_MAX_LENGTH}). The public read answers anything else with
 * a 404 before touching the database.
 */
export function isPublicSlug(value: string): boolean {
  return value.length <= PUBLIC_SLUG_MAX_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

/** Numbered tries (`-2` to `-9`) before the store's short id settles it. */
const NUMBERED_TRIES = 8;

/** The parts of a store its public address is built from. */
export interface PublicSlugSource {
  name?: string | null | undefined;
  type?: string | null | undefined;
  address?: { city?: string | null | undefined } | null | undefined;
}

/**
 * Latin, lower case, hyphens only. Arabic is transliterated (slugify's own
 * table), never stripped: a filter on `[a-z0-9]` turns every Arabic-only name
 * into the same empty string.
 */
const toSlug = (text: string | null | undefined): string =>
  slugify(text ?? '', { lower: true, strict: true, trim: true });

/** The last 6 hex of the id: unique enough to settle a collision, short enough to read. */
const shortIdOf = (id: Types.ObjectId): string => id.toHexString().slice(-6);

const clip = (slug: string, max: number): string =>
  slug.length <= max ? slug : slug.slice(0, max).replace(/-+$/, '');

/**
 * The address a store's public page lives at, before collisions:
 * `<name>-<city>`. A name with no letter or digit in any script (emoji only)
 * falls back to `<type>-<city>-<short id>`, so it can never be empty.
 */
export function publicSlugBase(store: PublicSlugSource, id: Types.ObjectId): string {
  const name = toSlug(store.name);
  const city = toSlug(store.address?.city);
  if (name !== '') {
    return clip([name, city].filter(Boolean).join('-'), PUBLIC_SLUG_MAX_LENGTH);
  }
  const type = toSlug(store.type) || 'shop';
  const shortId = shortIdOf(id);
  // The city has no length limit: clip it, never the short id that makes it unique.
  const head = clip(
    [type, city].filter(Boolean).join('-'),
    PUBLIC_SLUG_MAX_LENGTH - shortId.length - 1,
  );
  return `${head}-${shortId}`;
}

/**
 * Every address tried in order: the base, `-2` to `-9`, then the short id.
 * Each fits in {@link PUBLIC_SLUG_MAX_LENGTH}.
 */
export function publicSlugCandidates(base: string, id: Types.ObjectId): string[] {
  const suffixed = (suffix: string): string =>
    `${clip(base, PUBLIC_SLUG_MAX_LENGTH - suffix.length - 1)}-${suffix}`;
  const numbered = Array.from({ length: NUMBERED_TRIES }, (_, i) => suffixed(String(i + 2)));
  return [...new Set([base, ...numbered, suffixed(shortIdOf(id))])];
}

/**
 * What one write of a candidate did: `claimed` it, found it `taken` by
 * another store (the unique index refused it), or found the store
 * `already-set` (it has an address, which never changes).
 */
export type SlugClaimResult = 'claimed' | 'taken' | 'already-set';

/**
 * Claims the first free address for a store, through `tryClaim` (a
 * compare-and-set write the caller owns: the app's model or a migration's
 * collection). The unique index decides a race between two stores of the same
 * name, never a read before the write. Null when the store already had an
 * address or every candidate is taken.
 */
export async function claimPublicSlug(
  store: PublicSlugSource,
  id: Types.ObjectId,
  tryClaim: (slug: string) => Promise<SlugClaimResult>,
): Promise<string | null> {
  for (const slug of publicSlugCandidates(publicSlugBase(store, id), id)) {
    const result = await tryClaim(slug);
    if (result === 'claimed') {
      return slug;
    }
    if (result === 'already-set') {
      return null;
    }
  }
  return null;
}

/** A write refused by the unique `publicSlug` index. */
export function isPublicSlugTaken(error: unknown): boolean {
  const e = error as { code?: unknown; keyPattern?: Record<string, unknown> } | null;
  return e?.code === 11000 && e.keyPattern !== undefined && 'publicSlug' in e.keyPattern;
}

/** The one write a claim needs: the app's model (`.exec()`) or a migration's collection. */
export type SlugUpdateOne = (
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
) => Promise<{ matchedCount: number }>;

/**
 * The compare-and-set write behind {@link claimPublicSlug}: sets the address
 * only on a store that has none (`null` matches a missing field), so an
 * address is never replaced, and reads the unique index's refusal as `taken`.
 */
export function slugClaimWith(
  updateOne: SlugUpdateOne,
  id: Types.ObjectId,
): (slug: string) => Promise<SlugClaimResult> {
  return async slug => {
    try {
      const result = await updateOne({ _id: id, publicSlug: null }, { $set: { publicSlug: slug } });
      return result.matchedCount === 1 ? 'claimed' : 'already-set';
    } catch (error) {
      if (isPublicSlugTaken(error)) {
        return 'taken';
      }
      throw error;
    }
  };
}
