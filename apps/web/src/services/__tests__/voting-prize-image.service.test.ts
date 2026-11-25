/**
 * The prize picture upload against the real API client, stopped at the
 * transport (an axios adapter). The form tests mock `votingAdminService`
 * away, so only this would notice a wrong path, a JSON body, or the file sent
 * under another field name than the `image` the API reads
 * (`PrizeImageAdminController`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '@/lib/api-client';

import { votingAdminService } from '../voting.service';

const spec = JSON.parse(
  readFileSync(join(__dirname, '../../../../../packages/shared/openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, { requestBody?: { content?: object } }>> };

const URL_ANSWERED =
  'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/tv_2_cd.webp';

const sent: InternalAxiosRequestConfig[] = [];
const originalAdapter = apiClient.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  return {
    data: { status: 201, message: 'Prize image uploaded', data: { url: URL_ANSWERED } },
    status: 201,
    statusText: 'Created',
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

describe('votingAdminService.uploadPrizeImage', () => {
  it('posts the file as multipart under `image` to the documented route, and answers its URL', async () => {
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'جائزة 1.png', {
      type: 'image/png',
    });

    const res = await votingAdminService.uploadPrizeImage(file);

    expect(res.data.data.url).toBe(URL_ANSWERED);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe('post');
    expect(request?.url).toBe('/voting/admin/prize-images');
    expect(
      spec.paths['/api/v1/voting/admin/prize-images']?.['post']?.requestBody?.content,
    ).toHaveProperty('multipart/form-data');
    const body = request?.data as unknown;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect([...form.keys()]).toEqual(['image']);
    const part = form.get('image');
    expect(part).toBeInstanceOf(File);
    expect((part as File).name).toBe(file.name);
    expect((part as File).type).toBe('image/png');
    expect(String(request?.headers?.['Content-Type'])).toMatch(/^multipart\/form-data/);
  });
});
