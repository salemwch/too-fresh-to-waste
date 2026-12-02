/**
 * @jest-environment jsdom
 *
 * A download (`responseType: 'blob'`: the audit, analytics, config and offers
 * exports, the ESG PDF, the reporting bar) receives the API's refusal as a
 * Blob. The API client reads it back to JSON, so `useFailureCopy` shows the
 * server's reason and its reference instead of the generic fallback.
 */
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '../api-client';
import { parseBlobErrorBody } from '../blob-error-body';
import { serverMessage, serverReference } from '../server-message';

const refusal = { code: 'EXPORT_TOO_LARGE', message: 'Pick a shorter period.', errorId: 'ERR-7' };

/** An adapter that answers `status` with `data`, the way axios rejects a non-2xx answer. */
const answering =
  (status: number, data: unknown): AxiosAdapter =>
  async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, null, {
      data,
      status,
      statusText: '',
      headers: {},
      config,
    });
  };

const failureOf = async (adapter: AxiosAdapter): Promise<unknown> =>
  apiClient.get('/admin/offers/export', { responseType: 'blob', adapter }).then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => error,
  );

describe('a refused download', () => {
  it("carries the server's reason and reference, read back from the Blob", async () => {
    const body = new Blob([JSON.stringify(refusal)], { type: 'application/json; charset=utf-8' });

    const error = await failureOf(answering(422, body));

    expect(serverMessage(error)).toBe('Pick a shorter period.');
    expect(serverReference(error)).toBe('ERR-7');
  });

  it('keeps a Blob that is not JSON as it came (a proxy error page)', async () => {
    const page = new Blob(['<html>Bad gateway</html>'], { type: 'text/html' });

    const error = await failureOf(answering(502, page));

    expect((error as AxiosError).response?.data).toBe(page);
    expect(serverMessage(error)).toBeNull();
    expect(serverReference(error)).toBeNull();
  });

  it('leaves an answer that is already JSON untouched', async () => {
    const error = await failureOf(answering(400, refusal));

    expect((error as AxiosError).response?.data).toEqual(refusal);
  });

  it('passes a failure with no answer through (offline)', async () => {
    const offline: AxiosAdapter = async config => {
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    };

    const error = await failureOf(offline);

    expect((error as AxiosError).code).toBe('ERR_NETWORK');
    expect(serverMessage(error)).toBeNull();
  });
});

describe('parseBlobErrorBody', () => {
  it('reads a JSON Blob even when the engine has no Blob.text (FileReader)', async () => {
    const body = new Blob([JSON.stringify(refusal)], { type: 'application/json' });
    Object.defineProperty(body, 'text', { value: undefined });

    await expect(parseBlobErrorBody(body)).resolves.toEqual(refusal);
  });

  it.each([null, undefined, 'text', { a: 1 }])('returns %j as it came', async value => {
    await expect(parseBlobErrorBody(value)).resolves.toBe(value);
  });
});
