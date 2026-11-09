/**
 * The routes the Google sign-in, the merchant sign-up and the two-step step
 * call exist on the API with that method and those query parameters, read
 * from the generated `packages/shared/openapi.json`. A renamed or moved route
 * fails here instead of as a 404 in the browser.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { authService } from '../auth.service';
import { geolocationService } from '../geolocation.service';

const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('@/lib/api-client', () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

type Operation = { parameters?: Array<{ name: string; in: string }> };
const spec = JSON.parse(
  readFileSync(join(__dirname, '../../../../../packages/shared/openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, Operation>> };

/** The API client's base URL ends at the host; every route sits under the global prefix. */
const documented = (method: string, url: string): Operation | undefined =>
  spec.paths[`/api/v1${url}`]?.[method];

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

it.each([
  ['getGoogleNonce', () => authService.getGoogleNonce()],
  ['getPlacePhone', () => geolocationService.getPlacePhone('place-1')],
])('%s calls a documented GET route, with documented query parameters', (_name, call) => {
  void call();
  const [url, config] = mockGet.mock.calls[0] as [string, { params?: object } | undefined];
  const operation = documented('get', url);
  expect(operation).toBeDefined();
  const queryNames = (operation!.parameters ?? []).filter(p => p.in === 'query').map(p => p.name);
  for (const name of Object.keys(config?.params ?? {})) expect(queryNames).toContain(name);
});

it.each([
  ['googleSignIn', () => authService.googleSignIn({ idToken: 't', signInOnly: true })],
  [
    'googleMerchantSignup',
    () =>
      authService.googleMerchantSignup({
        idToken: 't',
        phoneNumber: '+21671123456',
        businessInfo: {} as never,
      }),
  ],
  ['verifyMfa', () => authService.verifyMfa({ mfaToken: 'c', code: '123456' })],
])('%s calls a documented POST route', (_name, call) => {
  void call();
  const [url] = mockPost.mock.calls[0] as [string];
  expect(documented('post', url)).toBeDefined();
});
