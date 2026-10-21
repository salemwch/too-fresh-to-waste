import { hasSessionHint, isProtectedPathname, SESSION_HINT_COOKIE } from '../session-hint';

describe('hasSessionHint', () => {
  it.each([
    [`${SESSION_HINT_COOKIE}=1`, true],
    [`NEXT_LOCALE=fr; ${SESSION_HINT_COOKIE}=1`, true],
    [`${SESSION_HINT_COOKIE}=1; NEXT_LOCALE=fr`, true],
    ['', false],
    ['NEXT_LOCALE=fr', false],
    // Cleared by the middleware: an empty value is not a session.
    [`${SESSION_HINT_COOKIE}=`, false],
    [`${SESSION_HINT_COOKIE}=0`, false],
    // A longer name that merely starts with ours.
    [`${SESSION_HINT_COOKIE}_old=1`, false],
  ])('%j -> %s', (cookie, expected) => {
    expect(hasSessionHint(cookie)).toBe(expected);
  });
});

describe('isProtectedPathname', () => {
  it.each([
    ['/fr/merchant/dashboard', true],
    ['/ar/admin/users', true],
    ['/merchant/orders', true],
    ['/fr', false],
    ['/fr/consumer', false],
    ['/en/merchant-signup', false],
    ['/fr/blog/merchant-guide', false],
    // The middleware matches `/merchant/`, so the bare segment is not protected
    // there either: the two must agree.
    ['/fr/merchant', false],
  ])('%s -> %s', (pathname, expected) => {
    expect(isProtectedPathname(pathname)).toBe(expected);
  });
});
