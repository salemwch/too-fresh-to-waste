/**
 * The Heroes Wall (`GET /heroes`) is identical for every visitor, so it is
 * cached as one shared entry - never keyed by viewer, per the caching rule in
 * CLAUDE.md. Every consent change deletes it, so opting out takes effect on
 * the next request rather than after the TTL.
 */
export const HERO_WALL_CACHE_KEY = 'public:hero-wall:v1';

/**
 * Five minutes: the bound on how long an account that stopped being eligible
 * without a consent change (suspended, blocked, role changed) can still be
 * listed.
 */
export const HERO_WALL_CACHE_TTL_SECONDS = 300;

/** The wall shows the top heroes by bags; `total` says how many there are. */
export const HERO_WALL_MAX_HEROES = 100;
