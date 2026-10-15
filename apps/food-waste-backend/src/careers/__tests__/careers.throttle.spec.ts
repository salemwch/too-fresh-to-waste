/**
 * The careers route's rate limit, over real HTTP.
 *
 * The route first shipped with `@Throttle` and no ThrottlerGuard. This backend
 * registers no global guard, so nothing was limited, and the static
 * authorization matrix could not see that the limit did nothing. This sends
 * real requests through the real guard and the app's ValidationPipe. The
 * service is replaced: storage is careers.integration.spec.ts's job.
 */
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';

import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import {
  CLIENT_IP_HEADER,
  ClientIpMiddleware,
  PROXY_AUTH_HEADER,
} from '../../common/middleware/client-ip.middleware';
import { CareersController } from '../careers.controller';
import { CareersService } from '../careers.service';

const PROXY_SECRET = 'p'.repeat(64);

const body = {
  name: 'Amira Ben Salah',
  email: 'amira@example.com',
  position: 'frontend',
  letter: 'I have built React Native apps for three years and I care about food waste.',
  consent: true,
};

describe('POST /careers/applications rate limit', () => {
  let app: INestApplication;
  let baseUrl: string;
  const apply = jest.fn();

  beforeEach(async () => {
    apply.mockReset().mockResolvedValue(undefined);
    process.env['TRUSTED_PROXY_SECRET'] = PROXY_SECRET;
    const moduleRef = await Test.createTestingModule({
      // The app's own throttler shape: one unnamed ("default") throttler with
      // a global limit far above the route's, so only the route's 5 can bite.
      imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 100 }] })],
      controllers: [CareersController],
      providers: [{ provide: CareersService, useValue: { apply } }],
    }).compile();

    app = moduleRef.createNestApplication();
    // First, as in AppModule: the visitor's address from the web proxy.
    const clientIp = new ClientIpMiddleware();
    app.use(clientIp.use.bind(clientIp));
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterEach(async () => {
    await app.close();
    delete process.env['TRUSTED_PROXY_SECRET'];
  });

  const post = async (payload: unknown, headers: Record<string, string> = {}): Promise<number> => {
    const response = await fetch(`${baseUrl}/careers/applications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    return response.status;
  };

  /** A request as the Vercel proxy sends it for a visitor at `address`. */
  const viaProxy = (address: string) => ({
    [CLIENT_IP_HEADER]: address,
    [PROXY_AUTH_HEADER]: PROXY_SECRET,
  });

  it('accepts five applications an hour from one address, then answers 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push(await post(body));
    }

    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    // The sixth never reached the service: nothing stored, nothing sent.
    expect(apply).toHaveBeenCalledTimes(5);
  });

  it('counts a rejected submission too, since the guard runs before validation', async () => {
    // Recorded behaviour, not an accident to fix silently: the client checks
    // the same rules first, so a person rarely spends a slot on a 400.
    for (let i = 0; i < 5; i += 1) {
      expect(await post({ ...body, email: 'not-an-email' })).toBe(400);
    }

    expect(await post(body)).toBe(429);
    expect(apply).not.toHaveBeenCalled();
  });

  it('gives each visitor behind the web proxy a budget of their own', async () => {
    // Every proxied request reaches the API from the same address (here
    // 127.0.0.1, in production Vercel's), so without the forwarded visitor
    // address the first applicant to use up five would block everyone.
    for (let i = 0; i < 5; i += 1) {
      expect(await post(body, viaProxy('41.226.11.5'))).toBe(201);
    }

    expect(await post(body, viaProxy('41.226.11.5'))).toBe(429);
    expect(await post(body, viaProxy('197.15.2.9'))).toBe(201);
  });

  it('ignores a forged visitor address that comes without the proxy secret', async () => {
    // A direct caller rotating the header must not get a fresh budget each time.
    for (let i = 0; i < 5; i += 1) {
      expect(await post(body, { [CLIENT_IP_HEADER]: `10.0.0.${i}` })).toBe(201);
    }

    expect(await post(body, { [CLIENT_IP_HEADER]: '10.0.0.99' })).toBe(429);
  });
});
