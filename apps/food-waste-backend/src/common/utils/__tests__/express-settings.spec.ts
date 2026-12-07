/**
 * `applyExpressSettings`, the settings `main.ts` applies, observed over real
 * HTTP on Nest's Express 5 adapter: what a controller receives, not what the
 * settings say.
 *
 * The query parser case is the one every route's safety rests on: no query
 * value can carry a MongoDB operator only because `simple` never builds an
 * object. Switching to `extended` makes `?status[$ne]=x` the object
 * `{ $ne: 'x' }` in every `@Query('status')`, and fails here.
 */
import { Controller, Get, Ip, Query, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { applyExpressSettings } from '../express-settings.util';

@Controller('echo')
class EchoController {
  @Get()
  echo(@Query() query: unknown, @Query('status') status: unknown, @Ip() ip: string) {
    return { query, status, ip };
  }
}

describe('applyExpressSettings (Express 5, real HTTP)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [EchoController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyExpressSettings(app.getHttpAdapter().getInstance());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  async function echo(
    search: string,
    headers: Record<string, string> = {},
  ): Promise<{ res: Response; body: { query: unknown; status: unknown; ip: string } }> {
    const res = await fetch(`${base}/echo${search}`, { headers });
    const body = (await res.json()) as { query: unknown; status: unknown; ip: string };
    return { res, body };
  }

  describe('query parser: simple', () => {
    it('an operator in brackets stays part of the key: the value is a plain string', async () => {
      const { body } = await echo('?status[$ne]=x&status[$gt]=&n[a][b]=1');

      expect(body.status).toBeUndefined();
      expect(body.query).toEqual({ 'status[$ne]': 'x', 'status[$gt]': '', 'n[a][b]': '1' });
    });

    it('a repeated key is a list of strings, never an object', async () => {
      const { body } = await echo('?status=a&status=b&s[]=c');

      expect(body.status).toEqual(['a', 'b']);
      expect(body.query).toEqual({ status: ['a', 'b'], 's[]': 'c' });
    });

    it('a dotted key stays one key', async () => {
      const { body } = await echo('?a.b=1&__proto__[x]=1');

      expect(body.query).toEqual({ 'a.b': '1', '__proto__[x]': '1' });
    });
  });

  it('does not advertise Express', async () => {
    const { res } = await echo('');

    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  describe('trust proxy: the first public address behind the internal hops', () => {
    it.each([
      ['one internal hop', '203.0.113.9, 10.27.19.6', '203.0.113.9'],
      ['two internal hops', '203.0.113.9, 10.27.19.6, 172.16.0.4', '203.0.113.9'],
      // A client-supplied entry left of the caller's real address is not believed.
      ['a spoofed entry before the real one', '198.51.100.1, 203.0.113.9, 10.0.0.1', '203.0.113.9'],
    ])('%s', async (_what, forwarded, expected) => {
      const { body } = await echo('', { 'X-Forwarded-For': forwarded });

      expect(body.ip).toBe(expected);
    });

    it('with no X-Forwarded-For, the socket address', async () => {
      const { body } = await echo('');

      expect(body.ip).toMatch(/127\.0\.0\.1$/);
    });
  });
});
