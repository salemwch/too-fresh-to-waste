import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { defineRouting } from 'next-intl/routing';
import { createNavigation } from 'next-intl/navigation';

import { unsavedChanges } from '@/lib/unsaved-changes';
import { locales, defaultLocale } from './config';

export const routing = defineRouting({
  // All supported locales
  locales,

  // Default locale (English)
  defaultLocale,

  // URL strategy: '/en/about', '/fr/about', '/ar/about'
  // Always show locale prefix for clarity and persistence
  localePrefix: 'always',

  // Alternate links for SEO (hreflang)
  alternateLinks: true,

  // Enable automatic locale detection from cookie
  // This allows language preference to persist across navigation
  localeDetection: true,
});

/**
 * Navigation helpers with locale awareness.
 *
 * `redirect` is exported alongside the rest because `next/navigation`'s version
 * has no idea locales exist: `redirect('/')` from `/fr/coming-soon` sends the
 * reader to the English home page. Every redirect in a locale-prefixed route
 * has to come from here.
 */
const navigation = createNavigation(routing);

export const { Link, redirect, usePathname } = navigation;
const { getPathname } = navigation;

type Router = ReturnType<typeof navigation.useRouter>;
type RouterHref = Parameters<Router['push']>[0];

/** The localized pathname a navigation lands on, as `location.pathname` reads it. */
function landingPathname(href: RouterHref, locale: string): string | null {
  try {
    return new URL(getPathname({ href, locale }), 'http://localhost').pathname;
  } catch {
    return null;
  }
}

/**
 * next-intl's router, with every navigation that leaves the page sent through
 * the unsaved-changes guard (DESIGN.md §15.6): a dirty form asks first. With
 * nothing dirty, or a push / replace to the same page (another query or hash),
 * it runs at once as before. `back` and `forward` have no known target, so a
 * dirty form always asks. `prefetch` and `refresh` never leave the page.
 */
/**
 * next-intl's router without the unsaved-changes guard, for a navigation the
 * app makes on its own that the reader cannot decline: a lost session sent to
 * sign-in, a role without access sent home, a verified address sent on.
 * Asking "leave this page?" there would only leave the reader on a page they
 * can no longer use. Anything the reader asks for goes through `useRouter`.
 */
export const useRedirectRouter = navigation.useRouter;

export function useRouter(): Router {
  const router = navigation.useRouter();
  const current = useLocale();
  return useMemo(
    () => ({
      ...router,
      push: (href, options) =>
        unsavedChanges.leave(
          () => router.push(href, options),
          landingPathname(href, options?.locale ?? current),
        ),
      replace: (href, options) =>
        unsavedChanges.leave(
          () => router.replace(href, options),
          landingPathname(href, options?.locale ?? current),
        ),
      back: () => unsavedChanges.leave(() => router.back()),
      forward: () => unsavedChanges.leave(() => router.forward()),
    }),
    [router, current],
  );
}
