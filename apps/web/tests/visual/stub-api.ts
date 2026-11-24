/**
 * The two public store routes the web reads on the server, answered from the
 * same fixture the unit tests use, so the real-browser suite can open a real
 * store page on the production build (store-page.spec.ts). Started by
 * playwright.config.ts before the app; Node runs this file as is (type
 * stripping), which is why its only import is a type import away from plain JS.
 * Never imported: Playwright loads its config as CommonJS. The port comes from
 * `STUB_API_PORT`, set by that config.
 *
 * GET /api/v1/public/merchants        -> the fixture's slug
 * GET /api/v1/public/merchants/<slug> -> the fixture, or 404 for any other slug
 * GET /api/v1/public/merchants/boulangerie-revalidate-test -> the fixture under that
 *   address, named `Revalidate <n>`, n counting the reads (the takedown test
 *   tells a fresh render from a cached one by it)
 * anything else                       -> 404
 */
import { createServer } from 'node:http';

import { storePageFixture } from '../../src/test-support/public-merchant-fixtures.ts';

const store = storePageFixture();
const LIST = '/api/v1/public/merchants';
const REVALIDATED = 'boulangerie-revalidate-test';
let revalidatedReads = 0;

const send = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://stub').pathname;
  if (req.method !== 'GET') return send(res, 405, { message: 'GET only' });
  if (path === LIST) return send(res, 200, { status: 'success', data: { slugs: [store.slug] } });
  if (path === `${LIST}/${store.slug}`) return send(res, 200, { status: 'success', data: store });
  if (path === `${LIST}/${REVALIDATED}`) {
    revalidatedReads += 1;
    const data = { ...store, slug: REVALIDATED, name: `Revalidate ${revalidatedReads}` };
    return send(res, 200, { status: 'success', data });
  }
  return send(res, 404, { status: 'error', message: 'Not found' });
}).listen(Number(process.env['STUB_API_PORT']), '127.0.0.1');
