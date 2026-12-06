/**
 * StorePageRevalidationService tells the website to drop a store's public
 * page at once (`POST <WEB_FRONTEND_URL>/api/revalidate/store`), after a write
 * that changes what the page shows. It runs fire-and-forget after the write
 * committed: it never throws, retries a failed call a few times with backoff,
 * and logs a final failure without the secret. The page's five-minute expiry
 * is the fallback, so an unconfigured service makes no call at all.
 *
 * Over real HTTP against a local server standing in for the website.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { STORE_PAGE_REVALIDATE_PATH } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { StorePageRevalidationService } from '../store-page-revalidation.service';

const SECRET = 'k'.repeat(40);

interface Received {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  body: unknown;
  /** When the call arrived (ms), to see the waits between attempts. */
  at: number;
}

describe('StorePageRevalidationService (real HTTP)', () => {
  let server: Server;
  let base: string;
  const received: Received[] = [];
  /** What the website answers, one status per call; the last one repeats. */
  let answers: Array<number | 'hang'> = [200];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
          body: raw ? (JSON.parse(raw) as unknown) : undefined,
          at: Date.now(),
        });
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        if (answer === 'hang') {
          return;
        }
        res.writeHead(answer ?? 200, {
          'content-type': 'application/json',
          ...(answer === 301 ? { location: '/elsewhere' } : {}),
        });
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  let warn: jest.SpyInstance;
  beforeEach(() => {
    received.length = 0;
    answers = [200];
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  const serviceWith = (env: Record<string, string | undefined>): StorePageRevalidationService => {
    const config = { get: (key: string) => env[key] } as unknown as ConfigService;
    const service = new StorePageRevalidationService(config);
    // Real waits are 1 s and 3 s; the order and count are what is tested here.
    // The timeout stays at the real 5 s: a short one turns a slow answer on a
    // busy machine into a retry, and a test expecting one request then sees two
    // (seen 2026-12-06 under a full gate run). Only the hang case shortens it.
    Object.assign(service, { retryDelaysMs: [0, 0] });
    return service;
  };
  const configured = () =>
    serviceWith({ WEB_FRONTEND_URL: `${base}/`, STORE_PAGE_REVALIDATE_SECRET: SECRET });

  it('POSTs the slug to the website route with the secret as a bearer', async () => {
    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(true);

    expect(received).toEqual([
      {
        method: 'POST',
        url: STORE_PAGE_REVALIDATE_PATH,
        authorization: `Bearer ${SECRET}`,
        body: { slug: 'boulangerie-lac' },
        at: expect.any(Number),
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('retries a failed call with backoff, and stops at the first success', async () => {
    answers = [503, 500, 200];

    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(true);

    expect(received).toHaveLength(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives up after three attempts and logs it once, without the secret', async () => {
    answers = [500];

    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(false);

    expect(received).toHaveLength(3);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('boulangerie-lac');
    expect(message).toContain('500');
    expect(message).not.toContain(SECRET);
  });

  it('sends the secret without the spaces around it in the setting', async () => {
    const service = serviceWith({
      WEB_FRONTEND_URL: base,
      STORE_PAGE_REVALIDATE_SECRET: `  ${SECRET}
`,
    });

    await expect(service.pageChanged('boulangerie-lac')).resolves.toBe(true);

    expect(received.map(call => call.authorization)).toEqual([`Bearer ${SECRET}`]);
  });

  it('waits the first delay before the second attempt and the second before the third', async () => {
    answers = [500];
    const service = configured();
    Object.assign(service, { retryDelaysMs: [20, 250] });

    await expect(service.pageChanged('boulangerie-lac')).resolves.toBe(false);

    const [first = 0, second = 0, third = 0] = received.map(call => call.at);
    expect(received).toHaveLength(3);
    // Timer slack only ever makes a wait longer, so the lower bounds are exact.
    expect(second - first).toBeGreaterThanOrEqual(15);
    expect(second - first).toBeLessThan(200);
    expect(third - second).toBeGreaterThanOrEqual(240);
  });

  it.each([400, 401, 403, 404, 499])(
    'does not retry a refusal (HTTP %i): it will not get right',
    async status => {
      answers = [status];

      await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(false);

      expect(received).toHaveLength(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain(String(status));
    },
  );

  it.each([408, 429, 500])('retries HTTP %i, which may pass next time', async status => {
    answers = [status, 200];

    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(true);

    expect(received).toHaveLength(2);
  });

  it('does not retry a wrong secret either', async () => {
    answers = [401];

    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(false);

    expect(received).toHaveLength(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('401');
  });

  it('counts a website that never answers as a failed attempt (its own timeout)', async () => {
    answers = ['hang'];
    const service = Object.assign(configured(), { timeoutMs: 300 });

    await expect(service.pageChanged('boulangerie-lac')).resolves.toBe(false);

    expect(received).toHaveLength(3);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(SECRET);
  });

  it('never follows a redirect: a POST turned into a GET drops nothing', async () => {
    answers = [301];

    await expect(configured().pageChanged('boulangerie-lac')).resolves.toBe(false);

    expect(received.every(call => call.url === STORE_PAGE_REVALIDATE_PATH)).toBe(true);
  });

  it('never rejects when the website cannot be reached at all', async () => {
    const service = serviceWith({
      WEB_FRONTEND_URL: 'http://127.0.0.1:1',
      STORE_PAGE_REVALIDATE_SECRET: SECRET,
    });

    await expect(service.pageChanged('boulangerie-lac')).resolves.toBe(false);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(SECRET);
  });

  it.each([
    ['no secret', { WEB_FRONTEND_URL: 'BASE' }],
    ['an empty secret', { WEB_FRONTEND_URL: 'BASE', STORE_PAGE_REVALIDATE_SECRET: '' }],
    ['no website address', { STORE_PAGE_REVALIDATE_SECRET: SECRET }],
    ['an empty website address', { WEB_FRONTEND_URL: ' ', STORE_PAGE_REVALIDATE_SECRET: SECRET }],
  ])('makes no call with %s: the five-minute expiry applies', async (_case, env) => {
    const resolved = Object.fromEntries(
      Object.entries(env).map(([k, v]) => [k, v === 'BASE' ? base : v]),
    );

    await expect(serviceWith(resolved).pageChanged('boulangerie-lac')).resolves.toBe(false);

    expect(received).toHaveLength(0);
    // Nothing was attempted, so nothing failed: no warning either.
    expect(warn).not.toHaveBeenCalled();
  });

  it('drops every trailing slash of the website address', async () => {
    const service = serviceWith({
      WEB_FRONTEND_URL: `${base}//`,
      STORE_PAGE_REVALIDATE_SECRET: SECRET,
    });

    await expect(service.pageChanged('boulangerie-lac')).resolves.toBe(true);

    expect(received.map(call => call.url)).toEqual([STORE_PAGE_REVALIDATE_PATH]);
  });

  it.each([null, undefined, '', '../admin', 'Chez Ali'])(
    'makes no call for %p, which is no store address',
    async slug => {
      await expect(configured().pageChanged(slug)).resolves.toBe(false);

      expect(received).toHaveLength(0);
    },
  );
});
