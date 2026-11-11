/**
 * The re-authenticated settings requests against the real API client, stopped
 * at the transport (an axios adapter): each sends the documented method and
 * path, the session's cookies, and the password in its JSON body. Every
 * component test mocks `settingsService` away, so only this would notice a
 * wrong path or a password left out of the body.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '@/lib/api-client';

import { settingsService } from '../settings.service';

const spec = JSON.parse(
  readFileSync(join(__dirname, '../../../../../packages/shared/openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, unknown>> };

/** The spec's path for a concrete one: `/auth/terminate-session/abc` is `{sessionId}`. */
function specPathOf(path: string): string | undefined {
  const full = `/api/v1${path}`;
  return Object.keys(spec.paths).find(candidate =>
    new RegExp(`^${candidate.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(full),
  );
}

const sent: InternalAxiosRequestConfig[] = [];
const originalAdapter = apiClient.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  return {
    data: { status: 'success', message: 'OK', data: {} },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

beforeAll(() => {
  apiClient.defaults.adapter = adapter;
});
afterAll(() => {
  if (originalAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = originalAdapter;
});
beforeEach(() => {
  sent.length = 0;
});

/** The one request sent: method, path, parsed body; and the route exists in the API's spec. */
function request() {
  expect(sent).toHaveLength(1);
  const config = sent[0]!;
  const method = (config.method ?? '').toLowerCase();
  const path = config.url ?? '';
  const documented = specPathOf(path);
  expect(documented).toBeDefined();
  expect(spec.paths[documented!]?.[method]).toBeDefined();
  expect(config.withCredentials).toBe(true);
  const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  return { method, path, body };
}

const PASSWORD = { currentPassword: 'Current#Pass1' };

describe.each([
  [
    'signing one device out',
    (payload: object) => settingsService.terminateSession('fam-1', payload),
    'post',
    '/auth/terminate-session/fam-1',
  ],
  [
    'signing every other device out',
    (payload: object) => settingsService.endOtherSessions(payload),
    'post',
    '/auth/sessions/end-others',
  ],
  [
    'signing every device out',
    (payload: object) => settingsService.logoutAll(payload),
    'post',
    '/auth/logout-all',
  ],
  [
    'deleting the account',
    (payload: object) => settingsService.deleteAccount(payload),
    'delete',
    '/auth/me',
  ],
] as const)('%s', (_label, send, method, path) => {
  it('sends the password in the body', async () => {
    await send(PASSWORD);
    expect(request()).toEqual({ method, path, body: PASSWORD });
  });

  it('sends an empty body for an account without a password', async () => {
    await send({});
    expect(request()).toEqual({ method, path, body: {} });
  });
});

it('a session id is one path segment, whatever it holds', async () => {
  await settingsService.terminateSession('a/b?c', {});
  expect(request().path).toBe('/auth/terminate-session/a%2Fb%3Fc');
});
