import { renderHook } from '@testing-library/react';

import { unsavedChanges } from '@/lib/unsaved-changes';

import { useRouter } from '../routing';

/**
 * `useRouter` from `@/i18n/routing` is the router web rule 2 says to navigate
 * with, so it is where router calls meet the unsaved-changes guard
 * (DESIGN.md §15.6; direct `next/navigation` callers are §19-E52). next-intl's
 * own router is replaced by spies.
 */

const inner = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  forward: jest.fn(),
  refresh: jest.fn(),
  prefetch: jest.fn(),
};

jest.mock('next-intl', () => ({ useLocale: () => 'en' }));
jest.mock('next-intl/navigation', () => ({
  createNavigation: () => ({
    Link: () => null,
    redirect: jest.fn(),
    usePathname: () => '/admin/notifications',
    useRouter: () => inner,
    // As next-intl's own: the query and hash stay on the path it returns.
    getPathname: ({
      href,
      locale,
    }: {
      href: string | { pathname: string; query?: Record<string, string> };
      locale: string;
    }) =>
      typeof href === 'string'
        ? `/${locale}${href}`
        : `/${locale}${href.pathname}${href.query ? `?${new URLSearchParams(href.query)}` : ''}`,
  }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  window.history.pushState({}, '', '/en/admin/notifications');
});
afterEach(() => {
  unsavedChanges.cancel();
  unsavedChanges.release('form');
});

const router = () => renderHook(() => useRouter()).result.current;

it('navigates at once while no form is dirty, with the same arguments', () => {
  const r = router();
  r.push('/admin/users', { scroll: false });
  r.replace('/admin/notifications', { locale: 'fr' });
  r.back();
  r.forward();
  expect(inner.push).toHaveBeenCalledWith('/admin/users', { scroll: false });
  expect(inner.replace).toHaveBeenCalledWith('/admin/notifications', { locale: 'fr' });
  expect(inner.back).toHaveBeenCalledTimes(1);
  expect(inner.forward).toHaveBeenCalledTimes(1);
});

it('keeps one identity across renders, so effects that depend on it do not run again', () => {
  const { result, rerender } = renderHook(() => useRouter());
  const first = result.current;
  rerender();
  expect(result.current).toBe(first);
});

describe('while a form is dirty', () => {
  beforeEach(() => unsavedChanges.hold('form'));

  it.each([
    ['push to another page', (r: ReturnType<typeof useRouter>) => r.push('/admin/users'), 'push'],
    [
      'replace into another language',
      (r: ReturnType<typeof useRouter>) => r.replace('/admin/notifications', { locale: 'ar' }),
      'replace',
    ],
    ['back', (r: ReturnType<typeof useRouter>) => r.back(), 'back'],
    ['forward', (r: ReturnType<typeof useRouter>) => r.forward(), 'forward'],
  ] as const)('%s waits for the answer, then runs once', (_, navigate, method) => {
    navigate(router());
    expect(inner[method]).not.toHaveBeenCalled();
    expect(unsavedChanges.getSnapshot().pending).toBe(true);
    unsavedChanges.confirm();
    expect(inner[method]).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a query object', { pathname: '/admin/notifications', query: { tab: 'performance' } }],
    ['a query string', '/admin/notifications?tab=performance'],
    ['a hash', '/admin/notifications#rules'],
  ])('a push to the same page with %s (another tab) is not held', (_, href) => {
    router().push(href);
    expect(inner.push).toHaveBeenCalledTimes(1);
  });

  it('refresh and prefetch never leave the page and are not held', () => {
    const r = router();
    r.refresh();
    r.prefetch('/admin/users');
    expect(inner.refresh).toHaveBeenCalledTimes(1);
    expect(inner.prefetch).toHaveBeenCalledTimes(1);
  });
});
