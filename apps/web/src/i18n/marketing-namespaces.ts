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
  // The launch modal's close button (`dialog.close`, via `ui/dialog`).
  'dialog',
  'footer',
  'heroesCta',
  'section2',
] as const;

/**
 * The group's error boundary, `(marketing)/error.tsx`. It renders in place of
 * a page that failed, inside the layout, so the layout sends its messages
 * around `{children}`; each page's own provider replaces them below it.
 */
export const MARKETING_ERROR_NAMESPACES = ['marketingError'] as const;

/** Per route, keyed by its path under (marketing)/, with `not-found` for the 404. */
export const MARKETING_ROUTE_NAMESPACES = {
  '/': [
    'audienceSplit',
    'header',
    'languageSwitcher',
    'rewards',
    'section2',
    'section3',
    'section4',
    'section5',
  ],
  '/blog': ['header', 'languageSwitcher'],
  '/blog/[slug]': ['header', 'languageSwitcher'],
  '/careers': ['careers', 'common', 'header', 'languageSwitcher'],
  '/companies': [
    'common',
    'companies',
    'dialog',
    'enterpriseInquiry',
    'header',
    'languageSwitcher',
  ],
  '/consumer': ['header', 'languageSwitcher'],
  '/contact': ['header', 'languageSwitcher'],
  '/dream': ['common', 'dream', 'header', 'languageSwitcher', 'rollout'],
  '/esg': ['header', 'languageSwitcher'],
  '/food-waste-facts': ['header', 'languageSwitcher'],
  '/heroes': ['header', 'heroesWall', 'languageSwitcher'],
  '/how-to-collect': ['header', 'languageSwitcher'],
  '/humanity-mission': ['header', 'languageSwitcher'],
  '/locations': ['header', 'languageSwitcher'],
  '/locations/[city]': ['header', 'languageSwitcher'],
  '/m/[slug]': ['header', 'languageSwitcher', 'storePageError'],
  '/marketplace-surprise-bag': ['header', 'languageSwitcher', 'revenueCalculator'],
  '/mission-driven': ['header', 'languageSwitcher', 'missionDriven'],
  '/parcless-bag': [
    'common',
    'dialog',
    'enterpriseInquiry',
    'header',
    'languageSwitcher',
    'parclessBag',
  ],
  '/partners': ['header', 'languageSwitcher'],
  'not-found': ['header', 'languageSwitcher'],
} as const satisfies Record<string, readonly string[]>;

export type MarketingRoute = keyof typeof MARKETING_ROUTE_NAMESPACES;
