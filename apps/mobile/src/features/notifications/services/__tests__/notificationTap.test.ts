/**
 * A tapped push: the one path every entry point takes (background tap, cold
 * start, the foreground toast). It reports the open once when the push names
 * a real send, then opens the screen the push is about. The report is
 * fire-and-forget: a slow or failed request never holds the screen back.
 */
const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { post: (...args: unknown[]) => mockPost(...args) },
}));

const mockNavigate = jest.fn();
jest.mock('@/navigation/navigationRef', () => ({
  navigateFromNotification: (...args: unknown[]) => mockNavigate(...args),
}));

const mockWarn = jest.fn();
jest.mock('@/utils/logger', () => ({
  Logger: {
    debug: jest.fn(),
    warn: (...a: unknown[]) => mockWarn(...a),
    info: jest.fn(),
    error: jest.fn(),
  },
}));

import { openFromNotification } from '../notificationTap';

const SEND_ID = '0123456789abcdef01234567';
const OFFER_ID = 'fedcba9876543210fedcba98';

beforeEach(() => {
  mockPost.mockReset().mockResolvedValue({ data: {} });
  mockNavigate.mockReset();
  mockWarn.mockReset();
});

const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

describe('openFromNotification', () => {
  it('reports the open of a real send once, then navigates with the whole payload', () => {
    const data = { trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID };

    openFromNotification(data);

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith(`/notifications/sends/${SEND_ID}/open`);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(data);
  });

  it('sends no AbortSignal: the request must outlive the screen change', () => {
    openFromNotification({ trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID });

    expect(mockPost.mock.calls[0]).toHaveLength(1);
  });

  it('a push with no sendId (every legacy type) reports nothing and still navigates', () => {
    openFromNotification({ trigger: 'order_confirmed', orderId: OFFER_ID });

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith({ trigger: 'order_confirmed', orderId: OFFER_ID });
  });

  it.each([
    ['empty', ''],
    ['too short', '0123456789abcdef0123456'],
    ['not hex', 'zzzzzzzzzzzzzzzzzzzzzzzz'],
    ['a path after the id', `${SEND_ID}/../x`],
    ['a prefix before the id', `x${SEND_ID}`],
  ])('a malformed sendId (%s) reports nothing and still navigates', (_case, sendId) => {
    openFromNotification({ trigger: 'favorite_back', offerId: OFFER_ID, sendId });

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('a failed report is only logged; navigation already happened', async () => {
    mockPost.mockRejectedValue(new Error('network down'));

    openFromNotification({ trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    await flush();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it('a report that throws before sending does not stop navigation', () => {
    mockPost.mockImplementation(() => {
      throw new Error('interceptor blew up');
    });

    openFromNotification({ trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it('navigation does not wait for the report to settle', () => {
    mockPost.mockReturnValue(new Promise(() => undefined));

    openFromNotification({ trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('each tap reports once: two taps, two reports, never more', () => {
    const data = { trigger: 'favorite_back', offerId: OFFER_ID, sendId: SEND_ID };

    openFromNotification(data);
    openFromNotification(data);

    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockNavigate).toHaveBeenCalledTimes(2);
  });
});
