/**
 * @jest-environment node
 */

/**
 * Where the middleware runs, checked with Next's own matcher
 * (`unstable_doesMiddlewareMatch`), against the real `config` export.
 *
 * Two things must hold, and nothing else checked either of them:
 *
 * - Static files never reach it. Every matched request runs at the edge, so a
 *   matcher that let `/_next/static/**` or images through would put the
 *   middleware in front of every asset on every page.
 * - Every dashboard page does. The static-file exclusion skips *any* path with
 *   a dot in it, so a protected dynamic route given a dotted value
 *   (`/admin/users/jane.doe`) would bypass the edge check. The pages are read
 *   from the app directory, so a route added later is covered without editing
 *   this file, and a dynamic one is tried with a dotted value.
 */
import fs from 'node:fs';
import path from 'node:path';

import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest, NextResponse } from 'next/server';

import { routing } from '../i18n/routing';

jest.mock('next-intl/middleware', () => ({
  __esModule: true,
  default: () => () => NextResponse.next(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the module Next loads, after the mock above
const middlewareModule = require('../middleware') as {
  config: { matcher: string[] };
  default: (request: NextRequest) => Promise<Response>;
};
const { config } = middlewareModule;

const matches = (url: string): boolean =>
  unstable_doesMiddlewareMatch({ config, url: `https://example.test${url}` });

const APP_LOCALE_DIR = path.join(__dirname, '..', 'app', '[locale]');

/**
 * URL paths of every page under a route group, with each dynamic segment
 * filled with a value containing a dot.
 */
function pagePaths(group: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, segments: string[]): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const segment = entry.name;
        const isGroup = segment.startsWith('(') && segment.endsWith(')');
        const isDynamic = segment.startsWith('[');
        walk(
          path.join(dir, segment),
          isGroup ? segments : [...segments, isDynamic ? 'a.b' : segment],
        );
      } else if (entry.name === 'page.tsx') {
        found.push(`/${segments.join('/')}`);
      }
    }
  };
  walk(path.join(APP_LOCALE_DIR, group), []);
  return found;
}

const PROTECTED_PAGES = [...pagePaths('(admin)'), ...pagePaths('(merchant)')];

describe('middleware matcher', () => {
  it('finds the dashboard pages it is about to check', () => {
    // Guards the walk itself: an empty list would make every case below pass.
    expect(PROTECTED_PAGES).toEqual(
      expect.arrayContaining(['/admin/dashboard', '/merchant/dashboard']),
    );
  });

  describe.each(routing.locales)('every dashboard page in %s', locale => {
    it.each(PROTECTED_PAGES)('runs on %s and sends a signed-out visitor to log in', async page => {
      const url = `/${locale}${page}`;

      expect(matches(url)).toBe(true);
      const response = await middlewareModule.default(
        new NextRequest(new URL(url, 'https://example.test')),
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toContain(`/${locale}/login`);
    });
  });

  it.each([
    '/_next/static/chunks/0cz1d0mv5g_q7.js',
    '/_next/static/css/app.css',
    '/_next/image?url=%2Fimages%2Fhero.webp&w=640&q=75',
    '/_vercel/insights/script.js',
    '/favicon.ico',
    '/favicon.svg',
    '/apple-touch-icon.png',
    '/site.webmanifest',
    '/robots.txt',
    '/sitemap.xml',
    '/images/logo.png',
    '/fonts/caveat.woff2',
    // The Sentry tunnel: a POST per event, nothing to route or check.
    '/monitoring',
    // The browser-alerts worker, with its Firebase config in the query.
    '/firebase-messaging-sw.js',
    '/firebase-messaging-sw.js?apiKey=k&projectId=p&messagingSenderId=1&appId=a',
  ])('skips %s', url => {
    expect(matches(url)).toBe(false);
  });

  it.each(['/', '/en', '/fr/about', '/ar/login', '/about'])(
    'runs on the page %s, which locale routing needs',
    url => {
      expect(matches(url)).toBe(true);
    },
  );

  // The dashboards' own matcher entry spells the locales out (Next reads the
  // matcher statically): a locale added to routing must be added there too.
  it('matches a dotted dashboard path in every locale routing knows, and only those', () => {
    for (const locale of routing.locales) {
      expect(matches(`/${locale}/merchant/orders/a.b`)).toBe(true);
      expect(matches(`/${locale}/admin/users/jane.doe`)).toBe(true);
    }
    expect(matches('/merchant/orders/a.b')).toBe(true);
    expect(matches('/de/merchant/orders/a.b')).toBe(false);
    expect(matches('/en/images/logo.png')).toBe(false);
    const entry = config.matcher.find(m => m.includes(':area('));
    expect(
      entry
        ?.match(/:locale\(([^)]*)\)/)?.[1]
        ?.split('|')
        .sort(),
    ).toEqual([...routing.locales].sort());
  });

  it('runs on API calls, which the proxy forwards with the visitor address', () => {
    expect(matches('/api/v1/auth/me')).toBe(true);
  });
});
