/**
 * The message namespaces the (marketing) layout sends to the client: only the
 * ones marketing client components use, which saves about 67% of the
 * serialised translation payload against sending them all.
 *
 * Its own module so tests can check a page's namespace is really sent: a page
 * rendered in a test with the full message files would pass even when the
 * layout leaves its namespace out, and production would show raw keys.
 */
export const MARKETING_NAMESPACES = [
  'hero',
  'rollout',
  'audienceSplit',
  'rewards',
  'dream',
  'careers',
  'missionDriven',
  'header',
  'footer',
  'section2',
  'section3',
  'section4',
  'section5',
  'marquee',
  'heroesCta',
  'heroesWall',
  'merchantSignup',
  'features',
  'howItWorks',
  'comingSoon',
  'appLaunchModal',
  'download',
  'cta',
  'testimonials',
  'nav',
  'common',
  'accessibility',
  'metadata',
  'business',
  'companies',
  'contact',
  'humanityMission',
  'foodWasteFacts',
  'blog',
  'parclessBag',
] as const;
