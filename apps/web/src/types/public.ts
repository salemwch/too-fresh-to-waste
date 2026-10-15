/** Shapes returned by the unauthenticated `/public/*` endpoints. */

type ZoneStatus = 'active' | 'coming_soon' | 'inactive';

export interface PublicZone {
  /** Geozone name — the key the waiting-list form posts back. */
  name: string;
  displayName: string;
  status: ZoneStatus;
  partners: number;
  bagsRescued: number;
  peopleWaiting: number;
  /** `0` when the zone runs no unlock campaign, so no meter is drawn. */
  foundingTarget: number;
  foundingSigned: number;
  launchedAt: string | null;
}

export interface PublicImpact {
  bagsRescued: number;
  mealsRescued: number;
  partners: number;
  carbonAvoidedKg: number;
  people: number;
  citiesLive: number;
  peopleWaiting: number;
  generatedAt: string;
}

/**
 * The community's progress toward the season's Big Prize (`GET /public/season`),
 * mirrored from `PublicSeason` in the backend's public.service.ts. `null` from
 * the endpoint means no season is running.
 */
export interface PublicSeason {
  /** Bags the community must save this season for the prize to unlock. */
  target: number;
  /** Bags saved inside the season so far. May pass `target`. */
  rescued: number;
  endsAt: string | null;
  goalMet: boolean;
}

/**
 * One person on the Heroes Wall (`GET /heroes`). Only people who switched the
 * wall on in the app appear, and the payload deliberately carries no id or
 * contact data. A shared photo is the same image the person uses elsewhere on
 * the platform, so it is only sent when they also switched the photo on.
 */
export interface PublicHero {
  /** 1-based place on the whole wall, by bags saved. */
  rank: number;
  /** First name and last initial, e.g. "Yassine B.". */
  displayName: string;
  /** Present only when the person also switched their photo on. */
  photoUrl: string | null;
  /** The shop city of most of their fulfilled orders; null when unknown. */
  city: string | null;
  bagsSaved: number;
  carbonAvoidedKg: number;
  /** `YYYY-MM-DD`: the day they joined the wall. */
  heroSince: string;
}

export interface PublicHeroWall {
  /** At most 100, already ranked. */
  heroes: PublicHero[];
  /** Everyone on the wall, which can exceed `heroes.length`. */
  total: number;
}

type WaitlistAudience = 'consumer' | 'merchant';

export interface JoinWaitlistPayload {
  email: string;
  zone: string;
  audience?: WaitlistAudience;
}
