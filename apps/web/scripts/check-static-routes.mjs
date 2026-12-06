#!/usr/bin/env node
/**
 * Fails the build when a page that should be served from the cache is rendered
 * on every request instead.
 *
 * Nothing else notices. From 2026-11-03 to 2026-11-23 the root `not-found.tsx`
 * read the locale cookie; Next.js renders that boundary in every page's tree,
 * so every page on the site became per-request. Type-check, tests and the build
 * stayed green, and the first visit after a quiet spell waited up to a minute
 * (the Arabic home page took 64 s once). With the cookie read removed, the
 * same build prerendered 210 pages instead of 9 (the visual harness, forced).
 *
 * It reads what Next itself decided, after `next build`:
 * - `.next/app-path-routes-manifest.json`: every page route;
 * - `.next/prerender-manifest.json`: the routes Next caches (`dynamicRoutes`
 *   holds each route with a dynamic segment it prerenders or caches on first
 *   visit; `routes` the plain static ones).
 * Every page must be cached unless it is listed in `PER_REQUEST` with its
 * reason. Runs as the second half of `pnpm build`, so on Vercel too: a site
 * that would silently go slow fails its deploy instead.
 *
 * What it cannot see: a page whose `generateStaticParams` returns [] (the store
 * page) is listed as cached whatever its tree reads, because the build renders
 * none of it. tests/visual/store-page.spec.ts opens a real one.
 *
 *   pnpm --filter @foodwaste/web build
 *   node apps/web/scripts/check-static-routes.mjs [distDir]   (again, without building)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/**
 * The pages rendered on every request on purpose. A prefix ends in `/` and
 * covers every page under it.
 */
export const PER_REQUEST = {
  '/[locale]/admin/': 'the admin layout reads the sidebar-collapsed cookie on the server, to draw it closed',
  '/[locale]/[...rest]':
    'any unknown path; it only renders the 404, and caching it would store one copy per junk URL',
  '/[locale]/r/[code]':
    'one page per referral code, any string: caching it would store one copy per code anyone types; it calls no API',
  '/[locale]/merchant/orders/[orderId]':
    'one page per order id, opened from a new-order alert: caching it would store one copy per id anyone types; the server only checks the id, the order is read in the browser',
};

const isExempt = route =>
  Object.keys(PER_REQUEST).some(key => (key.endsWith('/') ? route.startsWith(key) : route === key));

/**
 * The page routes Next renders on every request that `PER_REQUEST` does not
 * name, and the `PER_REQUEST` entries that match no page (a stale exemption
 * would quietly cover the next page given that name).
 */
export function findPerRequestPages(appPathRoutes, prerender) {
  const pages = Object.entries(appPathRoutes)
    .filter(([appPath]) => appPath.endsWith('/page'))
    .map(([, route]) => route);
  const cached = new Set([
    ...Object.keys(prerender.routes ?? {}),
    ...Object.keys(prerender.dynamicRoutes ?? {}),
  ]);
  const unexpected = [...new Set(pages)]
    .filter(route => !cached.has(route) && !isExempt(route))
    .sort();
  const stale = Object.keys(PER_REQUEST).filter(
    key => !pages.some(route => (key.endsWith('/') ? route.startsWith(key) : route === key)),
  );
  return { unexpected, stale };
}

/** Exit code: 0 clean, 1 a per-request page or a stale exemption. A missing manifest throws. */
export function main(distDir = join(ROOT, '.next')) {
  const readManifest = name => JSON.parse(readFileSync(join(distDir, name), 'utf8'));
  const { unexpected, stale } = findPerRequestPages(
    readManifest('app-path-routes-manifest.json'),
    readManifest('prerender-manifest.json'),
  );
  for (const route of unexpected) {
    console.error(`check-static-routes: ${route} renders on every request`);
  }
  for (const key of stale) {
    console.error(`check-static-routes: PER_REQUEST names ${key}, which is no page`);
  }
  if (unexpected.length > 0) {
    console.error(
      'Something in its tree reads the request (cookies(), headers(), searchParams, an uncached fetch). ' +
        'Move that read to the client or the middleware, or add the route to PER_REQUEST in ' +
        'apps/web/scripts/check-static-routes.mjs with the reason.',
    );
  }
  return unexpected.length > 0 || stale.length > 0 ? 1 : 0;
}

// Runs only as the entry point (Node 24); importing it, as the tests do, runs nothing.
if (import.meta.main) {
  process.exit(main(process.argv[2]));
}
