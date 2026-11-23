import { serverApiBaseUrl } from '../server-api-base-url';

describe('serverApiBaseUrl', () => {
  it('prefers the private address when one is set', () => {
    expect(
      serverApiBaseUrl({
        BACKEND_INTERNAL_URL: 'http://api.internal:3000/api/v1',
        NEXT_PUBLIC_API_URL: 'https://api.example.tn/api/v1',
      }),
    ).toBe('http://api.internal:3000/api/v1');
  });

  it('uses the public URL when it is absolute (direct mode)', () => {
    expect(serverApiBaseUrl({ NEXT_PUBLIC_API_URL: 'https://api.example.tn/api/v1' })).toBe(
      'https://api.example.tn/api/v1',
    );
  });

  it('in proxy mode, reaches the API at its real origin, not the relative path', () => {
    expect(
      serverApiBaseUrl({
        NEXT_PUBLIC_API_URL: '/api/v1',
        NEXT_PUBLIC_WS_URL: 'https://api.example.tn',
      }),
    ).toBe('https://api.example.tn/api/v1');
  });

  it('falls back to the local backend with nothing configured', () => {
    expect(serverApiBaseUrl({})).toBe('http://localhost:3000/api/v1');
    expect(serverApiBaseUrl({ NEXT_PUBLIC_API_URL: '/api/v1' })).toBe(
      'http://localhost:3000/api/v1',
    );
  });

  it('drops a trailing slash, so "/path" never doubles it', () => {
    expect(serverApiBaseUrl({ NEXT_PUBLIC_API_URL: 'https://api.example.tn/api/v1/' })).toBe(
      'https://api.example.tn/api/v1',
    );
    expect(
      serverApiBaseUrl({ NEXT_PUBLIC_API_URL: '/api/v1', NEXT_PUBLIC_WS_URL: 'https://a.tn/' }),
    ).toBe('https://a.tn/api/v1');
  });

  it.each([
    ['wss://api.example.tn', 'https://api.example.tn/api/v1'],
    ['ws://localhost:3000', 'http://localhost:3000/api/v1'],
    ['wss://api.example.tn/socket.io', 'https://api.example.tn/api/v1'],
  ])('reads a socket URL %j as its http origin, as next.config.js does', (ws, expected) => {
    expect(serverApiBaseUrl({ NEXT_PUBLIC_API_URL: '/api/v1', NEXT_PUBLIC_WS_URL: ws })).toBe(
      expected,
    );
  });

  it('treats a blank variable as unset, never as the address', () => {
    expect(
      serverApiBaseUrl({
        BACKEND_INTERNAL_URL: '',
        NEXT_PUBLIC_API_URL: 'https://api.example.tn/api/v1',
      }),
    ).toBe('https://api.example.tn/api/v1');
    expect(
      serverApiBaseUrl({
        BACKEND_INTERNAL_URL: '  ',
        NEXT_PUBLIC_API_URL: '/api/v1',
        NEXT_PUBLIC_WS_URL: '',
      }),
    ).toBe('http://localhost:3000/api/v1');
  });

  it('accepts surrounding spaces and an upper-case scheme', () => {
    expect(serverApiBaseUrl({ NEXT_PUBLIC_API_URL: ' HTTPS://api.example.tn/api/v1 ' })).toBe(
      'HTTPS://api.example.tn/api/v1',
    );
  });

  it('a socket URL that is not a URL falls back to the local backend', () => {
    expect(
      serverApiBaseUrl({ NEXT_PUBLIC_API_URL: '/api/v1', NEXT_PUBLIC_WS_URL: 'not a url' }),
    ).toBe('http://localhost:3000/api/v1');
  });
});
