/**
 * Where the login page sends someone after sign-in. The value comes from the
 * URL, so anyone can write it: it must never take the user off this site.
 */
import { safeCallbackPath } from '../login-callback';

const ORIGIN = 'https://toofreshtowaste.com';

describe('safeCallbackPath', () => {
  // What middleware, AuthGuard and silent-refresh put in the URL (each sends
  // encodeURIComponent(pathname); URLSearchParams.get has decoded it).
  it.each([
    ['/fr/merchant/offers', '/fr/merchant/offers'],
    ['/ar/admin/dashboard', '/ar/admin/dashboard'],
    ['/en/merchant/orders?status=pending', '/en/merchant/orders?status=pending'],
    ['/fr/merchant/offers#new', '/fr/merchant/offers#new'],
    ['/fr/%D8%B9%D8%B1%D8%A8%D9%8A', '/fr/%D8%B9%D8%B1%D8%A8%D9%8A'],
  ])('keeps our own path %p', (raw, expected) => {
    expect(safeCallbackPath(raw, ORIGIN)).toBe(expected);
  });

  it('keeps a full URL on this origin, as its path', () => {
    expect(safeCallbackPath(`${ORIGIN}/fr/merchant/offers`, ORIGIN)).toBe('/fr/merchant/offers');
  });

  it.each([
    ['another site', 'https://evil.example/fr'],
    ['protocol-relative', '//evil.example'],
    ['backslash, read by the browser as //', '/\\evil.example'],
    ['two backslashes', '\\\\evil.example'],
    ['tab inside, stripped by the browser', '/\t/evil.example'],
    ['newline inside, stripped by the browser', '/\n/evil.example'],
    ['javascript: scheme', 'javascript:alert(1)'],
    ['data: scheme', 'data:text/html,<script>alert(1)</script>'],
    ['our host over plain http', 'http://toofreshtowaste.com/fr'],
    ['our name as a subdomain of another', 'https://toofreshtowaste.com.evil.example/fr'],
    ['credentials in front of another host', 'https://toofreshtowaste.com@evil.example/fr'],
  ])('refuses %s', (_label, raw) => {
    expect(safeCallbackPath(raw, ORIGIN)).toBeNull();
  });

  it.each([null, ''])('returns null when there is no value (%p)', raw => {
    expect(safeCallbackPath(raw, ORIGIN)).toBeNull();
  });

  it('returns null instead of throwing on a value that is not a URL at all', () => {
    // A bare host with a bad port fails to parse even against a base.
    expect(safeCallbackPath('https://toofreshtowaste.com:99999/fr', ORIGIN)).toBeNull();
  });

  it('does not decode a second time: a malformed escape stays in the path, nothing throws', () => {
    // The old check ran decodeURIComponent on this and threw a URIError while
    // the page rendered.
    expect(safeCallbackPath('/fr/%E0%A4%A', ORIGIN)).toBe('/fr/%E0%A4%A');
  });
});
