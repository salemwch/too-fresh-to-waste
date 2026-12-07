/**
 * `KonnectService.getPaymentDetails` asks Konnect for exactly one payment.
 *
 * The reference is one path segment of a request sent with our API key. It
 * used to go in as typed: `../x` became `/payments/../x`, which the URL parser
 * resolves to `/x`, another Konnect path. Every caller goes through here (the
 * subscription verify route and webhook, the order payment webhook,
 * reconciliation and expiry), so the segment is encoded here, and a bare dot
 * segment, which encoding leaves as it is, is refused.
 */
import { ConfigService } from '@nestjs/config';

import { expectAppError } from '../../../../test/helpers/expect-app-error';
import { KonnectService } from '../konnect.service';

const API_URL = 'https://konnect.test/api/v2';

describe('KonnectService.getPaymentDetails', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  let service: KonnectService;

  beforeEach(() => {
    const settings: Record<string, string> = {
      KONNECT_API_KEY: 'test-key',
      KONNECT_WALLET_ID: 'wallet',
      KONNECT_API_URL: API_URL,
    };
    const config = {
      get: (key: string, fallback?: string) => settings[key] ?? fallback,
    } as unknown as ConfigService;
    service = new KonnectService(config);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ payment: { id: 'p', amount: 1, status: 'completed' } })),
    );
    jest.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const requestedUrl = (): URL => new URL(fetchMock.mock.calls[0]?.[0] ?? '');

  it.each([
    [
      'a Konnect reference',
      '6a7cc8351442e84477d1aea1',
      '/api/v2/payments/6a7cc8351442e84477d1aea1',
    ],
    ['a stub reference', 'stub-12500-a3f9c1d0e7b2', '/api/v2/payments/stub-12500-a3f9c1d0e7b2'],
    ['a path traversal, kept inside one segment', '../x', '/api/v2/payments/..%2Fx'],
    ['a deeper traversal', '../../admin', '/api/v2/payments/..%2F..%2Fadmin'],
    ['a query of its own, kept in the path', 'a?b=1', '/api/v2/payments/a%3Fb%3D1'],
    ['a fragment, kept in the path', 'a#b', '/api/v2/payments/a%23b'],
  ])('asks for %s at one payment path', async (_label, ref, pathname) => {
    await service.getPaymentDetails(ref);

    const url = requestedUrl();
    expect(url.origin).toBe('https://konnect.test');
    expect(url.pathname).toBe(pathname);
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
  });

  it.each([
    ['an empty reference', ''],
    ['a dot segment', '.'],
    ['a parent segment', '..'],
  ])('refuses %s without calling Konnect', async (_label, ref) => {
    await expectAppError(service.getPaymentDetails(ref), 503, 'PAYMENT_VERIFY_FAILED');

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
