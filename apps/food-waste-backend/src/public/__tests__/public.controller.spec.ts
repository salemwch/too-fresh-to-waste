/**
 * The public controller's handlers, as the marketing site reads them.
 *
 * The service's figures are proved against a real database in
 * public-service.integration.spec.ts. What that spec cannot see is the
 * handler's own shape: the web reads `response.data.data`, so a handler that
 * returned its payload under any key but `data` would leave the homepage jar
 * empty while every service test stayed green.
 */
import { PublicController } from '../public.controller';
import { PublicService } from '../public.service';

const SEASON = {
  target: 30000,
  rescued: 18300,
  endsAt: '2027-04-01T00:00:00.000Z',
  goalMet: false,
};

describe('PublicController', () => {
  let controller: PublicController;
  const getSeason = jest.fn();

  beforeEach(() => {
    getSeason.mockReset();
    // Built by hand: only the handler is under test, not the waitlist route's
    // throttler guard, which would pull the throttler module into DI.
    controller = new PublicController({ getSeason } as unknown as PublicService);
  });

  it('serves the live season under `data`, where the web reads it', async () => {
    getSeason.mockResolvedValue(SEASON);

    const response = await controller.getSeason();
    expect(response).toEqual({ message: expect.any(String), data: SEASON });
  });

  it('serves an explicit null between seasons, not an empty object', async () => {
    getSeason.mockResolvedValue(null);

    const response = await controller.getSeason();
    expect(response.data).toBeNull();
  });
});
