/**
 * Every (marketing) route sends its client components exactly the translation
 * namespaces they read (src/i18n/marketing-namespaces.ts), no more, no less.
 *
 * - "No less" is the raw-key bug: a client component reading a namespace its
 *   provider does not carry shows `namespace.key` in production.
 * - "No more" is the payload this registry exists to cut: every marketing page
 *   used to receive all 35 namespaces.
 *
 * The truth is computed, not restated: each route file's client import graph
 * is walked (src/test-support/client-namespaces.ts) and compared with its
 * registry entry. A new page, a new client component or a new useTranslations
 * call fails here until the registry agrees.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { render } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';

import Footer from '@/components/layout/Footer';
import Header from '@/components/layout/Header';
import {
  MARKETING_ERROR_NAMESPACES,
  MARKETING_LAYOUT_NAMESPACES,
  MARKETING_ROUTE_NAMESPACES,
  type MarketingRoute,
} from '@/i18n/marketing-namespaces';
import { pickMessages } from '@/lib/pick-messages';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { clientNamespacesOf } from '@/test-support/client-namespaces';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  usePathname: () => '/',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('next/navigation', () => ({ usePathname: () => '/fr' }));

const MARKETING = join(__dirname, '..', '..', 'app', '[locale]', '(marketing)');
const LOCALES = { en, fr, ar } as const;

/**
 * Sent twice on one page by design: StoreButtons (layout's footer and the
 * homepage's Section2) reads it in both subtrees, and providers do not merge.
 * 354 B gz on the homepage only.
 *
 * `dialog` (one key, the close button's name) is read by the layout's launch
 * modal and by a page dialog on /companies and /parcless-bag: a few bytes.
 */
const KNOWN_OVERLAP: Partial<Record<MarketingRoute, readonly string[]>> = {
  '/': ['section2'],
  '/companies': ['dialog'],
  '/parcless-bag': ['dialog'],
};

/** page.tsx / not-found.tsx files, with the registry key each one maps to. */
function routeFiles(dir = MARKETING): Array<{ file: string; key: string }> {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === '__tests__' || name.startsWith('_') ? [] : routeFiles(path);
    }
    if (name !== 'page.tsx' && name !== 'not-found.tsx') return [];
    const route = relative(MARKETING, dirname(path)).split(sep).join('/');
    const key = name === 'not-found.tsx' ? 'not-found' : `/${route}`.replace(/\/$/, '') || '/';
    return [{ file: path, key }];
  });
}

const ROUTES = routeFiles();
const sorted = (list: readonly string[]) => [...list].sort();
const registry = MARKETING_ROUTE_NAMESPACES as Record<string, readonly string[]>;

it('finds the marketing routes', () => {
  expect(ROUTES.length).toBeGreaterThan(15);
  expect(ROUTES.map(r => r.key)).toEqual(expect.arrayContaining(['/', '/heroes', 'not-found']));
});

/**
 * A segment's `error.tsx` renders inside the segment's layout in place of the
 * page, so the route's entry must cover it too, and only the layout can send it.
 * The group's own `(marketing)/error.tsx` is not the homepage's: it covers
 * every page and has its own entry (MARKETING_ERROR_NAMESPACES, below).
 */
const errorBoundaryOf = (page: string): string | null => {
  if (dirname(page) === MARKETING) return null;
  const file = join(dirname(page), 'error.tsx');
  return existsSync(file) ? file : null;
};

describe.each(ROUTES)('$key', ({ file, key }) => {
  const errorBoundary = key === 'not-found' ? null : errorBoundaryOf(file);
  const needed = sorted([
    ...new Set([
      ...clientNamespacesOf(file),
      ...(errorBoundary ? clientNamespacesOf(errorBoundary) : []),
    ]),
  ]);

  it('sends an error boundary its messages from the layout, the provider above it', () => {
    if (!errorBoundary || clientNamespacesOf(errorBoundary).length === 0) return;
    const layout = join(dirname(file), 'layout.tsx');
    expect(existsSync(layout) ? readFileSync(layout, 'utf8') : '').toContain(
      `MARKETING_ROUTE_NAMESPACES['${key}']`,
    );
  });

  it('its registry entry is exactly what its client components read', () => {
    if (needed.length === 0) {
      expect(registry[key]).toBeUndefined();
    } else {
      expect(sorted(registry[key] ?? [])).toEqual(needed);
    }
  });

  it('wraps its content in its own entry (in the page, or the layout of a client page)', () => {
    if (needed.length === 0) return;
    const layout = join(dirname(file), 'layout.tsx');
    const sources = [readFileSync(file, 'utf8')];
    if (key !== '/' && statSync(dirname(file)).isDirectory()) {
      try {
        sources.push(readFileSync(layout, 'utf8'));
      } catch {
        /* no co-located layout */
      }
    }
    expect(sources.join('\n')).toContain(`MARKETING_ROUTE_NAMESPACES['${key}']`);
  });

  it('sends nothing the layout already sends, beyond the documented overlap', () => {
    const overlap = (registry[key] ?? []).filter(ns =>
      (MARKETING_LAYOUT_NAMESPACES as readonly string[]).includes(ns),
    );
    expect(sorted(overlap)).toEqual(sorted(KNOWN_OVERLAP[key as MarketingRoute] ?? []));
  });
});

describe('the (marketing) layout', () => {
  const layout = join(MARKETING, 'layout.tsx');

  it('sends exactly what its own components read', () => {
    expect(sorted(MARKETING_LAYOUT_NAMESPACES)).toEqual(clientNamespacesOf(layout));
  });

  it('wraps only its own components, not the pages', () => {
    const source = readFileSync(layout, 'utf8');
    const own = '<ClientMessages namespaces={MARKETING_LAYOUT_NAMESPACES}>';
    expect(source).toContain(own);
    // {children} sits outside the provider: each page brings its own.
    expect(source.indexOf('{children}')).toBeLessThan(source.indexOf(own));
  });

  it('sends the group error boundary exactly what it reads, around the pages', () => {
    expect(sorted(MARKETING_ERROR_NAMESPACES)).toEqual(
      clientNamespacesOf(join(MARKETING, 'error.tsx')),
    );
    expect(readFileSync(layout, 'utf8')).toContain(
      '<ClientMessages namespaces={MARKETING_ERROR_NAMESPACES}>{children}</ClientMessages>',
    );
  });
});

it('every registry entry belongs to a route that exists', () => {
  const keys = new Set(ROUTES.map(r => r.key));
  expect(Object.keys(MARKETING_ROUTE_NAMESPACES).filter(k => !keys.has(k))).toEqual([]);
});

describe.each(Object.entries(LOCALES))('in %s', (locale, messages) => {
  const all = messages as unknown as AbstractIntlMessages;

  it('every registered namespace exists', () => {
    const declared = new Set([
      ...MARKETING_ERROR_NAMESPACES,
      ...MARKETING_LAYOUT_NAMESPACES,
      ...Object.values(MARKETING_ROUTE_NAMESPACES).flat(),
    ]);
    expect([...declared].filter(ns => !(ns in all))).toEqual([]);
  });

  // Rendered with only what their provider really sends: a key outside it
  // reports MISSING_MESSAGE through onError and shows as `namespace.key`.
  const renderWith = (namespaces: readonly string[], ui: ReactElement) => {
    const onError = jest.fn();
    const result = render(
      <NextIntlClientProvider
        locale={locale}
        messages={pickMessages(all, namespaces)}
        onError={onError}
      >
        {ui}
      </NextIntlClientProvider>,
    );
    return { ...result, onError };
  };

  beforeAll(() => {
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: jest.fn() });
  });

  it('the header renders from a page provider alone', () => {
    const { container, onError } = renderWith(MARKETING_ROUTE_NAMESPACES['/blog'], <Header />);
    expect(onError).not.toHaveBeenCalled();
    expect(container.textContent).not.toMatch(/\bheader\.[a-zA-Z]/);
  });

  it('the footer renders from the layout provider alone', () => {
    const { container, onError } = renderWith(MARKETING_LAYOUT_NAMESPACES, <Footer />);
    expect(onError).not.toHaveBeenCalled();
    expect(container.textContent).not.toMatch(/\bfooter\.[a-zA-Z]/);
  });

  it('a namespace left out is reported and visible, never silently empty', () => {
    const { container, onError } = renderWith(['header'], <Footer />);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'MISSING_MESSAGE' }));
    expect(container.textContent).toMatch(/footer\.sections/);
  });
});
