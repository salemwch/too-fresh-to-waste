/**
 * Registration chains: every key that is declared in one file and resolved in
 * another must exist on both ends.
 *
 * ## Why this suite exists
 *
 * Adding a feature here is rarely one edit. A sidebar entry is a `titleKey` in
 * `navigation.config.ts` AND a label in three locale files. A page is a route
 * AND a namespace in its layout's `*_NAMESPACES` array. Miss the second half
 * and nothing fails: `tsc` sees a string, the build succeeds, the tests pass,
 * and the defect surfaces as `MISSING_MESSAGE` in a user's console.
 *
 * That is exactly what happened with the admin commission page - the nav entry
 * shipped without `dashboard.nav.commission`, and the error only appeared when
 * someone opened an unrelated admin tab.
 *
 * These are cheap, exhaustive checks over the whole tree rather than a rule
 * anyone has to remember. A new nav item with no label fails here, in CI,
 * before it reaches a browser.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { clientNamespacesOf } from '@/test-support/client-namespaces';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

const LOCALES = { en, fr, ar } as const;
type LocaleName = keyof typeof LOCALES;
const LOCALE_NAMES = Object.keys(LOCALES) as LocaleName[];

/** Resolves `a.b.c` against a messages object. */
function lookup(messages: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (acc, key) =>
        typeof acc === 'object' && acc !== null ? (acc as Record<string, unknown>)[key] : undefined,
      messages,
    );
}

// ─── Sidebar navigation ──────────────────────────────────────────────────────

describe('navigation config resolves against every locale', () => {
  const navSource = read('src/config/navigation.config.ts');
  const titleKeys = [...new Set([...navSource.matchAll(/titleKey: '([^']+)'/g)].map(m => m[1]!))];

  it('finds nav entries to check, so this suite is not vacuous', () => {
    expect(titleKeys.length).toBeGreaterThan(10);
  });

  it.each(LOCALE_NAMES)('every titleKey has a label in %s', locale => {
    const missing = titleKeys.filter(key => !lookup(LOCALES[locale], `dashboard.nav.${key}`));

    // Named rather than counted: the failure message should say which entry to
    // add, not just that one is absent.
    expect(missing).toEqual([]);
  });

  it('every nav href points at a route that exists', () => {
    const hrefs = [...new Set([...navSource.matchAll(/href: '(\/[^']+)'/g)].map(m => m[1]!))];

    // A nav entry pointing at a missing route is a 404 reachable from the
    // sidebar - the same class of defect as a missing label, one layer out.
    const missing = hrefs.filter(href => {
      const candidates = [
        `src/app/[locale]/(admin)${href}/page.tsx`,
        `src/app/[locale]/(merchant)${href}/page.tsx`,
        `src/app/[locale]${href}/page.tsx`,
      ];
      return !candidates.some(rel => {
        try {
          read(rel);
          return true;
        } catch {
          return false;
        }
      });
    });

    expect(missing).toEqual([]);
  });
});

// ─── Site header and footer ──────────────────────────────────────────────────

/**
 * The marketing header's menus and the footer write their routes as literals,
 * and nothing compared them with the app tree: a renamed or deleted page left
 * a 404 one click from every page of the site. Links are read in every form
 * these files use (`href: '/x'`, `href='/x'`, a ternary, a template such as
 * `/locations/${slug}`), and the tree the way Next.js turns it into URLs:
 * `(group)` and `@slot` folders add no segment, `_private` folders are not
 * routes, and a catch-all such as `[...rest]` (the 404 page) proves nothing,
 * since it matches any path.
 */
describe('site header and footer links resolve to real pages', () => {
  const APP_ROOT = 'src/app/[locale]';
  const FILES = ['src/components/layout/Header.tsx', 'src/components/layout/Footer.tsx'];

  function routesUnder(rel: string, segments: string[] = []): string[][] {
    const entries = readdirSync(join(ROOT, rel), { withFileTypes: true });
    return entries.flatMap(entry => {
      if (entry.isFile() && /^page\.(tsx|ts|jsx|js|mdx)$/.test(entry.name)) return [segments];
      if (!entry.isDirectory() || entry.name.startsWith('_')) return [];
      const addsNoSegment = /^\(.+\)$/.test(entry.name) || entry.name.startsWith('@');
      return routesUnder(
        `${rel}/${entry.name}`,
        addsNoSegment ? segments : [...segments, entry.name],
      );
    });
  }

  const routes = routesUnder(APP_ROOT);

  /** `[city]` takes any one segment; `[...rest]` and `[[...x]]` take anything, so never count. */
  const isOneSegmentParam = (segment: string) => /^\[[^.[\]]+\]$/.test(segment);

  /** Whether a link reaches a real page. `*` stands for an interpolated segment. */
  function resolves(href: string): boolean {
    // `/#faq` is the homepage plus an anchor; the anchor is the page's business.
    const wanted = (href.split('#')[0] ?? '').split('/').filter(Boolean);
    return routes.some(
      route =>
        route.length === wanted.length &&
        route.every((segment, i) =>
          wanted[i] === '*'
            ? isOneSegmentParam(segment)
            : segment === wanted[i] || isOneSegmentParam(segment),
        ),
    );
  }

  /** Every root-relative link literal on a line that sets an href. */
  const linksIn = (file: string) => [
    ...new Set(
      read(file)
        .split('\n')
        .filter(line => line.includes('href'))
        .flatMap(line => [...line.matchAll(/(['"`])(\/[^'"`]*)\1/g)].map(m => m[2]!))
        .map(link => link.replace(/\$\{[^}]*\}/g, '*')),
    ),
  ];

  it('finds the pages, so this suite is not vacuous', () => {
    expect(resolves('/')).toBe(true);
    expect(resolves('/heroes')).toBe(true);
    expect(resolves('/locations/*')).toBe(true);
  });

  it('a link to no page does not resolve, even with the catch-all 404 route in the tree', () => {
    expect(resolves('/heroez')).toBe(false);
    expect(resolves('/heroes/*')).toBe(false);
  });

  it('reads every form of link these files use', () => {
    const header = linksIn(FILES[0]!);
    const footer = linksIn(FILES[1]!);

    expect(header).toEqual(expect.arrayContaining(['/careers', '/login', '/#features']));
    expect(footer).toEqual(expect.arrayContaining(['/heroes', '/locations', '/locations/*']));
  });

  it.each(FILES)('%s links only to pages that exist', file => {
    const hrefs = linksIn(file);
    expect(hrefs.length).toBeGreaterThan(5);

    expect(hrefs.filter(href => !resolves(href))).toEqual([]);
  });

  it.each(FILES)('%s links to the heroes wall, so the page is reachable from every page', file => {
    expect(linksIn(file)).toContain('/heroes');
  });
});

// ─── Route-group namespaces ──────────────────────────────────────────────────

/**
 * `pickMessages` hands a client only the namespaces its layout lists. A page
 * using a namespace the layout never registered renders raw `namespace.key`
 * strings - see `.claude/rules/web.md` rule 11.
 */
describe('route-group layouts register the namespaces their pages use', () => {
  const GROUPS = [
    { name: 'admin', layout: 'src/app/[locale]/(admin)/layout.tsx' },
    { name: 'merchant', layout: 'src/app/[locale]/(merchant)/layout.tsx' },
  ] as const;

  /** `const X_NAMESPACES = [...] as const` in a group layout. */
  const declaredIn = (layout: string): string[] => {
    const block = read(layout).match(/_NAMESPACES = \[([\s\S]*?)\] as const;/);
    expect(block).not.toBeNull();
    return [...block![1]!.matchAll(/'([^']+)'/g)].map(m => m[1]!);
  };

  it.each(GROUPS)('$name registers every namespace it declares', ({ layout }) => {
    const declared = declaredIn(layout);
    expect(declared.length).toBeGreaterThan(3);

    // A namespace registered but absent from the messages is dead weight that
    // silently ships nothing. The opposite direction, a namespace the pages
    // read but the layout never registered, is the next test.
    const unknown = declared.filter(ns => !(ns in (en as Record<string, unknown>)));
    expect(unknown).toEqual([]);
  });

  /**
   * Every group whose layout hands its client code a picked subset of the
   * messages. A client component reading a namespace outside that subset
   * renders raw keys: PasswordStrengthIndicator read `auth` on the merchant
   * security page and the merchant signup page, and neither group carried it.
   * `(marketing)` is per route and has its own suite (marketing-messages).
   */
  const PICKING_GROUPS = ['(admin)', '(auth)', '(legal)', '(merchant)', '(merchant-onboarding)'];
  const ROUTE_FILE = /^(page|layout|error|loading|not-found|template)\.tsx$/;

  const routeFilesUnder = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === '__tests__' ? [] : routeFilesUnder(path);
      return ROUTE_FILE.test(entry.name) ? [path] : [];
    });

  it('every picking group is listed, so a new one cannot go unchecked', () => {
    const picking = readdirSync(join(ROOT, 'src/app/[locale]'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\(.+\)$/.test(entry.name))
      .filter(entry => {
        try {
          return /_NAMESPACES = \[/.test(read(`src/app/[locale]/${entry.name}/layout.tsx`));
        } catch {
          return false;
        }
      })
      .map(entry => entry.name);
    expect(picking.sort()).toEqual([...PICKING_GROUPS].sort());
  });

  it.each(PICKING_GROUPS)('%s registers every namespace its client code reads', group => {
    const declared = new Set(declaredIn(`src/app/[locale]/${group}/layout.tsx`));
    const files = routeFilesUnder(join(ROOT, 'src/app/[locale]', group));
    expect(files.length).toBeGreaterThan(0);

    const unregistered = files.flatMap(file =>
      clientNamespacesOf(file)
        .filter(ns => !declared.has(ns))
        .map(ns => `${relative(ROOT, file).split(sep).join('/')} reads '${ns}'`),
    );
    expect(unregistered).toEqual([]);
  });
});

// ─── Locale parity for every namespace ───────────────────────────────────────

describe('locales carry identical key sets', () => {
  const flatten = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.entries(value).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k))
      : [prefix];

  /**
   * Namespaces added since this suite was written are covered automatically:
   * the list is derived from `en`, not restated. A namespace added to one
   * locale only fails here without anyone remembering to extend a fixture.
   */
  const namespaces = Object.keys(en as Record<string, unknown>);

  it('has namespaces to compare', () => {
    expect(namespaces.length).toBeGreaterThan(10);
  });

  it.each(['fr', 'ar'] as const)('%s matches en key for key', locale => {
    const enKeys = new Set(flatten(en));
    const otherKeys = new Set(flatten(LOCALES[locale]));

    const missingInOther = [...enKeys].filter(k => !otherKeys.has(k));
    const extraInOther = [...otherKeys].filter(k => !enKeys.has(k));

    expect({ missing: missingInOther, extra: extraInOther }).toEqual({ missing: [], extra: [] });
  });
});
