/**
 * A points donation is a whole number of points (`DonatePointsDto.amount`).
 * It was `@IsNumber() @Min(1)`, so 1.04 points went through and left a
 * fractional balance. Real controller, validation pipe, error filter and
 * HTTP; the service is a stand-in, since what is under test is what reaches it.
 */
import { Test } from '@nestjs/testing';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SeasonProgressService } from '../../voting/services/season-progress.service';
import { LoyaltyController } from '../loyalty.controller';
import { LoyaltyService } from '../loyalty.service';
import { GamificationService } from '../services/gamification.service';
import { HeroWallService } from '../services/hero-wall.service';
import { PrizeClaimService } from '../services/prize-claim.service';

import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';

type Json = Record<string, unknown>;

const USER_ID = '650000000000000000000001';

describe('POST /loyalty/donate takes whole points only (HTTP)', () => {
  let app: INestApplication;
  let base: string;
  const donatePoints = jest.fn();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { id: USER_ID, userId: USER_ID, role: 'consumer' };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LoyaltyController],
      providers: [
        { provide: LoyaltyService, useValue: { donatePoints } },
        { provide: GamificationService, useValue: {} },
        { provide: PrizeClaimService, useValue: {} },
        { provide: HeroWallService, useValue: {} },
        { provide: SeasonProgressService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    donatePoints.mockReset();
    donatePoints.mockResolvedValue({ success: true, pointsDonated: 1, remainingPoints: 0 });
  });

  const donate = async (
    amount: unknown,
    locale = 'en',
  ): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}/loyalty/donate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': locale },
      body: JSON.stringify({ amount }),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  it.each([1, 25])('%p points: accepted and handed to the service as is', async amount => {
    const reply = await donate(amount);

    expect(reply.status).toBe(200);
    expect(donatePoints).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ amount }));
  });

  it.each([
    ['en', 'Enter a whole number.'],
    ['fr', 'Saisissez un nombre entier.'],
    ['ar', 'أدخل عددًا صحيحًا.'],
  ])(
    '1.04 points (%s): 400, a whole number asked for, nothing donated',
    async (locale, message) => {
      const reply = await donate(1.04, locale);

      expect(reply.status).toBe(400);
      expect(reply.body['errors']).toEqual([
        expect.objectContaining({ field: 'amount', code: 'VALIDATION_INTEGER', message }),
      ]);
      expect(donatePoints).not.toHaveBeenCalled();
    },
  );

  it.each([0, 0.5, '5'])('%p: 400, nothing donated', async amount => {
    const reply = await donate(amount);

    expect(reply.status).toBe(400);
    expect(donatePoints).not.toHaveBeenCalled();
  });
});
