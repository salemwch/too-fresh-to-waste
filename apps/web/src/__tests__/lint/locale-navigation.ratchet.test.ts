/**
 * @jest-environment node
 *
 * Web rule 2: navigation goes through `@/i18n/routing` (`Link`, `useRouter`,
 * `useRedirectRouter`, `usePathname`, `redirect`), which keep the reader's
 * language. `next/link` and `next/navigation`'s router and pathname know
 * nothing of it: a `next/link` to `/admin/health` sent an admin reading in
 * French to the English page (the dashboard alert band, until 2026-12-02),
 * and fourteen files rebuilt `/${locale}/...` by hand around them.
 *
 * What `@/i18n/routing` does not wrap stays allowed from `next/navigation`:
 * `useSearchParams`, `useParams`, `notFound`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/**
 * Outside `[locale]`: no language is known there, so no locale-aware helper
 * can run. Each says so in its own header.
 */
const ALLOWED = new Map<string, string>([
  ['app/global-error.tsx', 'replaces the root layout: reads the language from the raw path'],
  ['app/not-found.tsx', 'a URL that never reached [locale]: links in all three languages'],
]);

const NEXT_LINK = /from\s+['"]next\/link['"]/u;
/** `useRouter`, `usePathname` or `redirect` imported from next/navigation. */
const NEXT_ROUTER =
  /import\s*\{[^}]*\b(?:useRouter|usePathname|redirect|permanentRedirect)\b[^}]*\}\s*from\s*['"]next\/navigation['"]/u;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== 'node_modules') sourceFiles(full, out);
    } else if (/\.tsx?$/u.test(entry) && !/\.(test|spec|d)\.tsx?$/u.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = sourceFiles(SRC).map(file => ({
  rel: relative(SRC, file).replace(/\\/gu, '/'),
  text: readFileSync(file, 'utf8'),
}));

const bypassesLocale = (text: string) => NEXT_LINK.test(text) || NEXT_ROUTER.test(text);

describe('navigation keeps the reader’s language', () => {
  it('the scan finds what it looks for (it is not vacuous)', () => {
    expect(bypassesLocale("import Link from 'next/link';")).toBe(true);
    expect(bypassesLocale("import { useRouter, useSearchParams } from 'next/navigation';")).toBe(
      true,
    );
    expect(bypassesLocale("import { usePathname } from 'next/navigation';")).toBe(true);
    expect(bypassesLocale("import { useSearchParams } from 'next/navigation';")).toBe(false);
    expect(bypassesLocale("import { notFound } from 'next/navigation';")).toBe(false);
  });

  it('no file outside the list links or navigates around @/i18n/routing', () => {
    const offenders = files
      .filter(f => !ALLOWED.has(f.rel))
      .filter(f => bypassesLocale(f.text))
      .map(f => f.rel);

    expect(offenders).toEqual([]);
  });

  it('every listed file still exists and still needs its place (a stale entry is removed)', () => {
    const stale = [...ALLOWED.keys()].filter(rel => {
      const file = files.find(f => f.rel === rel);
      return file === undefined || !bypassesLocale(file.text);
    });

    expect(stale).toEqual([]);
  });

  it('no file rebuilds a localized path by hand', () => {
    // `/${locale}/...` handed to a router or a pathname check: the helpers add it.
    const byHand =
      /(?:router\.(?:push|replace)|pathname\.startsWith|pathname ===)\(?\s*`\/\$\{locale\}/u;
    // The middleware reads raw request URLs on the edge, before any locale is resolved.
    const offenders = files
      .filter(f => f.rel !== 'middleware.ts' && byHand.test(f.text))
      .map(f => f.rel);

    expect(offenders).toEqual([]);
  });
});
