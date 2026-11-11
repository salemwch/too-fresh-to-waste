/**
 * The two ways a driver tells the team something went wrong:
 * `POST /drivers/orders/:id/reports` keeps the order, `/fail` cancels it. What
 * each body carries is asserted here; the GPS reading is the hook's.
 */

const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { post: (...args: unknown[]) => mockPost(...args) },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
}));

import { driverService } from '../driver.service';

const POINT = { lat: 36.81, lng: 10.18, accuracyMeters: 12 };
const FAILURE = { reason: 'CUSTOMER_REFUSED', recovery: 'RECOVERABLE_PENDING' } as const;

beforeEach(() => mockPost.mockReset());

describe('driverService.sendReport', () => {
  it('posts the body as given and returns the recorded report', async () => {
    const report = { id: 'report-1', kind: 'REPORT', reason: 'STORE_CLOSED' };
    mockPost.mockResolvedValue({ data: { success: true, data: report } });
    const body = { reason: 'STORE_CLOSED', ...POINT } as const;

    await expect(driverService.sendReport('o-1', body)).resolves.toEqual(report);

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/o-1/reports', body);
  });

  it('passes a refusal through untouched', async () => {
    const limit = { response: { status: 409, data: { code: 'DRIVER_REPORT_LIMIT_REACHED' } } };
    mockPost.mockRejectedValue(limit);

    await expect(
      driverService.sendReport('o-1', { reason: 'OTHER', note: 'x', ...POINT }),
    ).rejects.toBe(limit);
  });
});

describe('driverService.failDelivery', () => {
  beforeEach(() => mockPost.mockResolvedValue({ data: { data: { _id: 'o-1' } } }));

  it('adds the point when there is one', async () => {
    await driverService.failDelivery('o-1', FAILURE, POINT);

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/o-1/fail', { ...FAILURE, ...POINT });
  });

  it('sends the failure alone when there is no point', async () => {
    await driverService.failDelivery('o-1', { ...FAILURE, notes: 'n' }, null);

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/o-1/fail', { ...FAILURE, notes: 'n' });
  });

  it('sends the failure alone when no point is passed', async () => {
    await driverService.failDelivery('o-1', FAILURE);

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/o-1/fail', FAILURE);
  });
});
