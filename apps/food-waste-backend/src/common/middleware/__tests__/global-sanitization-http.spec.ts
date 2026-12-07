/**
 * What `GlobalSanitizationMiddleware` changes, over real HTTP on Nest's
 * Express 5 adapter, mounted as `AppModule.configure` mounts it
 * (`forRoutes('*')`), with the app's Express settings.
 *
 * The body only. It used to rewrite the query and the route parameters too,
 * and the controller received both exactly as sent: Express 5 parses
 * `req.query` again on every read, and the router sets the parameters after
 * the middleware ran. Those cases are pinned here so the coverage is never
 * again assumed: query and route values are checked where they are declared
 * (strict DTOs, `@ObjectIdParam` / `@ObjectIdQuery`), and a query value
 * cannot carry an operator (`express-settings.spec.ts`).
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Module,
  Param,
  Post,
  Query,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { applyExpressSettings } from '../../utils/express-settings.util';
import { SanitizationUtil } from '../../utils/sanitization.util';
import { GlobalSanitizationMiddleware } from '../global-sanitization.middleware';

@Controller('echo')
class EchoController {
  @Post(':id')
  @HttpCode(200)
  body(@Body() body: unknown): unknown {
    return body;
  }

  @Get(':id')
  query(@Param('id') id: string, @Query() query: unknown): unknown {
    return { id, query };
  }
}

@Module({
  controllers: [EchoController],
  providers: [SanitizationUtil, GlobalSanitizationMiddleware],
})
class EchoModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(GlobalSanitizationMiddleware).forRoutes('*');
  }
}

describe('GlobalSanitizationMiddleware over HTTP (Express 5)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({ imports: [EchoModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyExpressSettings(app.getHttpAdapter().getInstance());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  async function post(body: string): Promise<unknown> {
    const res = await fetch(`${base}/echo/1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as unknown;
    return json;
  }

  it('strips markup from every string of the body, at any depth', async () => {
    const received = await post(
      JSON.stringify({
        name: '<script>alert(1)</script>Pizza',
        items: ['<b>bread</b>', 3],
        address: { city: '<img src=x onerror=alert(1)>Tunis' },
      }),
    );

    expect(received).toEqual({ name: 'Pizza', items: ['bread', 3], address: { city: 'Tunis' } });
  });

  it('drops prototype keys from the body, at any depth', async () => {
    const received = await post(
      '{"ok":1,"__proto__":{"admin":true},"nested":{"constructor":{"prototype":{"x":1}},"y":2}}',
    );

    expect(received).toEqual({ ok: 1, nested: { y: 2 } });
  });

  it('leaves the query and the route parameter as sent: checked where they are declared', async () => {
    const res = await fetch(
      `${base}/echo/${encodeURIComponent('<b>7</b>')}?q=${encodeURIComponent('<i>x</i>')}&k[$ne]=1`,
    );

    expect(await res.json()).toEqual({
      id: '<b>7</b>',
      query: { q: '<i>x</i>', 'k[$ne]': '1' },
    });
  });
});
