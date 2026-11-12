/**
 * The admin driver-report requests against the real API client, stopped at the
 * transport (an axios adapter): each sends a method and path the API's spec
 * documents, with the filters as query params and the review as
 * `ReviewDriverReportDto`. The page tests mock `adminService` away, so only
 * this would notice a wrong path or a blank note sent to the API.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '@/lib/api-client';

import { adminService } from '../admin.service';

const spec = JSON.parse(
  readFileSync(join(__dirname, '../../../../../packages/shared/openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, unknown>> };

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
    data: { status: 200, message: 'OK', data: {} },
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

function request() {
  expect(sent).toHaveLength(1);
  const config = sent[0]!;
  const method = (config.method ?? '').toLowerCase();
  const path = config.url ?? '';
  const documented = specPathOf(path);
  expect(documented).toBeDefined();
  expect(spec.paths[documented!]?.[method]).toBeDefined();
  const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  return { method, path, params: config.params as unknown, body };
}

const ID = '66a1b2c3d4e5f6789012ab01';

it('lists with the filters as query params', async () => {
  await adminService.getDriverReports({
    reviewStatus: 'OPEN',
    kind: 'FAILURE',
    page: 2,
    limit: 20,
  });
  expect(request()).toMatchObject({
    method: 'get',
    path: '/admin/driver-reports',
    params: { reviewStatus: 'OPEN', kind: 'FAILURE', page: 2, limit: 20 },
  });
});

it('reads one report by id', async () => {
  await adminService.getDriverReport(ID);
  expect(request()).toMatchObject({ method: 'get', path: `/admin/driver-reports/${ID}` });
});

it('marks reviewed with the note', async () => {
  await adminService.reviewDriverReport(ID, 'Called the customer');
  expect(request()).toMatchObject({
    method: 'patch',
    path: `/admin/driver-reports/${ID}`,
    body: { reviewStatus: 'REVIEWED', adminNote: 'Called the customer' },
  });
});

it('marks reviewed without a note: the field is left out, never sent blank', async () => {
  await adminService.reviewDriverReport(ID);
  expect(request().body).toEqual({ reviewStatus: 'REVIEWED' });
});
