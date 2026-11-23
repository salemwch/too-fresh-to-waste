/**
 * The build gate that keeps public pages served from the cache
 * (`scripts/check-static-routes.mjs`), against hand-built manifests shaped like
 * the ones Next writes. The broken case is the real one: on 2026-11-23 the
 * prerender manifest held only the visual harness, robots and the sitemap.
 */
import { PER_REQUEST, findPerRequestPages } from '../../../scripts/check-static-routes.mjs';

const APP_PATHS = {
  '/[locale]/(marketing)/page': '/[locale]',
  '/[locale]/(marketing)/consumer/page': '/[locale]/consumer',
  '/[locale]/(marketing)/m/[slug]/page': '/[locale]/m/[slug]',
  '/[locale]/(marketing)/[...rest]/page': '/[locale]/[...rest]',
  '/[locale]/(referral)/r/[code]/page': '/[locale]/r/[code]',
  '/[locale]/(admin)/admin/users/page': '/[locale]/admin/users',
  '/[locale]/(admin)/admin/orders/page': '/[locale]/admin/orders',
  '/sitemap.xml/route': '/sitemap.xml',
  '/[locale]/opengraph-image/route': '/[locale]/opengraph-image',
};

const cachedEverywhere = {
  routes: { '/en': {}, '/sitemap.xml': {} },
  dynamicRoutes: { '/[locale]': {}, '/[locale]/consumer': {}, '/[locale]/m/[slug]': {} },
};

describe('findPerRequestPages', () => {
  it('passes when every page is cached or exempt with a reason', () => {
    expect(findPerRequestPages(APP_PATHS, cachedEverywhere)).toEqual({
      unexpected: [],
      stale: [],
    });
  });

  it('names every public page that went per-request, as on 2026-11-23', () => {
    const broken = { routes: { '/sitemap.xml': {} }, dynamicRoutes: {} };
    expect(findPerRequestPages(APP_PATHS, broken).unexpected).toEqual([
      '/[locale]',
      '/[locale]/consumer',
      '/[locale]/m/[slug]',
    ]);
  });

  it('names a store page that stopped being cached on its own', () => {
    const { '/[locale]/m/[slug]': _store, ...rest } = cachedEverywhere.dynamicRoutes;
    expect(
      findPerRequestPages(APP_PATHS, { ...cachedEverywhere, dynamicRoutes: rest }).unexpected,
    ).toEqual(['/[locale]/m/[slug]']);
  });

  it('ignores route handlers: only pages are held to it', () => {
    const { unexpected } = findPerRequestPages(APP_PATHS, cachedEverywhere);
    expect(unexpected).not.toContain('/[locale]/opengraph-image');
  });

  it('exempts a prefix entry for every page under it, and an exact entry for that page only', () => {
    const withAdminLookalike = {
      ...APP_PATHS,
      '/[locale]/(marketing)/r/[code]/extra/page': '/[locale]/r/[code]/extra',
    };
    expect(findPerRequestPages(withAdminLookalike, cachedEverywhere).unexpected).toEqual([
      '/[locale]/r/[code]/extra',
    ]);
  });

  it('reports an exemption that matches no page, so it cannot cover the next one by accident', () => {
    const { '/[locale]/(referral)/r/[code]/page': _referral, ...withoutReferral } = APP_PATHS;
    expect(findPerRequestPages(withoutReferral, cachedEverywhere).stale).toEqual([
      '/[locale]/r/[code]',
    ]);
  });

  it('gives every exemption a reason', () => {
    for (const reason of Object.values(PER_REQUEST)) {
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});
