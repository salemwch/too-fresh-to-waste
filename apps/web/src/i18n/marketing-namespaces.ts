/**
 * The translation namespaces each part of the (marketing) group sends to the
 * browser: exactly the ones its client components read, and no more.
 *
 * Server components translate on the server and need nothing here; only
 * client components read messages from a NextIntlClientProvider. Every
 * marketing page used to receive all 35 marketing namespaces (~22 KB gz of
 * each page's RSC payload, 2026-10-19), most of them read only on the server
 * or only by other pages.
 *
 * Providers do not merge: an inner NextIntlClientProvider replaces its
 * parent's messages. So the layout's provider wraps only the layout's own
 * components, and each route wraps its content in its own (ClientMessages),
 * which keeps any namespace from being sent twice.
 *
 * Kept exact by src/__tests__/i18n/marketing-messages.test.ts, which walks
 * each route's client imports (src/test-support/client-namespaces.ts): a
 * missing namespace renders raw keys, an extra one is dead weight, and both
 * fail there.
 */

/** HeroesCta, Footer and AppLaunchModal, rendered by the (marketing) layout. */
export const MARKETING_LAYOUT_NAMESPACES = [
  'appLaunchModal',
  'footer',
  'heroesCta',
  'section2',
] as const;

/** Per route, keyed by its path under (marketing)/, with `not-found` for the 404. */
export const MARKETING_ROUTE_NAMESPACES = {
  '/': ['audienceSplit', 'header', 'rewards', 'section2', 'section3', 'section4', 'section5'],
  '/blog': ['header'],
  '/blog/[slug]': ['header'],
  '/careers': ['careers', 'header'],
  '/companies': ['companies', 'header'],
  '/consumer': ['header'],
  '/contact': ['header'],
  '/dream': ['dream', 'header', 'rollout'],
  '/esg': ['header'],
  '/food-waste-facts': ['header'],
  '/heroes': ['header', 'heroesWall'],
  '/how-to-collect': ['header'],
  '/humanity-mission': ['header'],
  '/locations': ['header'],
  '/locations/[city]': ['header'],
  '/marketplace-surprise-bag': ['header', 'revenueCalculator'],
  '/mission-driven': ['header', 'missionDriven'],
  '/parcless-bag': ['header', 'parclessBag'],
  '/partners': ['header'],
  'not-found': ['header'],
} as const satisfies Record<string, readonly string[]>;

export type MarketingRoute = keyof typeof MARKETING_ROUTE_NAMESPACES;
