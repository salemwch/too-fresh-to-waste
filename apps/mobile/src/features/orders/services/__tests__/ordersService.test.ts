/**
 * ordersService — Unit Tests
 *
 * Focus: the error-mapping surface (where payment/order bugs hide) and the
 * payUrl handoff for online payments. axios stays real so isAxiosError /
 * isCancel behave exactly as in production; only the network client is stubbed.
 */

import { orderIssueErrorKey } from '../../utils/orderIssueErrors';
import { ORDER_ISSUE_UPLOAD_TIMEOUT_MS, ordersService } from '../ordersService';

import type { CreateOrderDto } from '../../types/order.types';

// Stub the network layer only. unwrapBackendResponse mirrors the real contract
// (payload lives at response.data.data) without dragging in Keychain/store/i18n.
const mockPost = jest.fn();
const mockGet = jest.fn();
const mockPatch = jest.fn();

jest.mock('@/services/apiClient', () => ({
  apiClient: {
    post: (...args: unknown[]) => mockPost(...args),
    get: (...args: unknown[]) => mockGet(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

interface AxiosLikeErrorInit {
  data?: unknown;
  code?: string;
  message?: string;
}

/** Build an object axios.isAxiosError recognises (isAxiosError === true). */
function makeAxiosError({ data, code, message }: AxiosLikeErrorInit): unknown {
  return {
    isAxiosError: true,
    ...(data !== undefined ? { response: { data } } : {}),
    ...(code !== undefined ? { code } : {}),
    message: message ?? 'Request failed',
    toJSON: () => ({}),
  };
}

const envelope = <T>(data: T, extra: Record<string, unknown> = {}) => ({
  data: { status: 200, message: 'ok', data, ...extra },
});

const ORDER_DTO: CreateOrderDto = {
  items: [{ offerId: 'offer-1', quantity: 1 }],
  establishmentId: 'est-1',
  pickupTimeSlot: { startTime: '14:00', endTime: '16:00' },
  pickupDate: new Date(Date.now() + 3600_000).toISOString(),
  paymentMethod: 'online',
} as CreateOrderDto;

beforeEach(() => {
  mockPost.mockReset();
  mockGet.mockReset();
  mockPatch.mockReset();
});

describe('ordersService.createOrder', () => {
  it('returns the order with payUrl for an online payment', async () => {
    mockPost.mockResolvedValue(
      envelope({ _id: 'o1', orderNumber: 'A1' }, { payUrl: 'https://konnect.pay/xyz' }),
    );

    const order = await ordersService.createOrder(ORDER_DTO);

    expect(order._id).toBe('o1');
    expect(order.payUrl).toBe('https://konnect.pay/xyz');
    expect(mockPost).toHaveBeenCalledWith('/orders', ORDER_DTO, expect.any(Object));
  });

  it('returns the order WITHOUT a payUrl for a cash order', async () => {
    mockPost.mockResolvedValue(envelope({ _id: 'o2', orderNumber: 'A2' }));

    const order = await ordersService.createOrder({
      ...ORDER_DTO,
      paymentMethod: 'cash_on_pickup',
    });

    expect(order._id).toBe('o2');
    expect(order.payUrl).toBeUndefined();
  });

  it('preserves the phone-verification error object (code + flags) for the retry flow', async () => {
    mockPost.mockRejectedValue(
      makeAxiosError({
        data: {
          code: 'PHONE_VERIFICATION_REQUIRED',
          message: 'Phone verification required',
          requiresPhoneSetup: true,
          requiresPhoneVerification: false,
        },
      }),
    );

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toMatchObject({
      code: 'PHONE_VERIFICATION_REQUIRED',
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
    });
  });

  it('preserves a pickup error payload (code) so the UI can map it', async () => {
    mockPost.mockRejectedValue(
      makeAxiosError({ data: { statusCode: 400, code: 'CODE_EXPIRED', message: 'expired' } }),
    );

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toMatchObject({
      code: 'CODE_EXPIRED',
    });
  });

  it('flattens NestJS validation constraint arrays into a readable message', async () => {
    mockPost.mockRejectedValue(
      makeAxiosError({
        data: { message: [{ constraints: { isNotEmpty: 'quantity must not be empty' } }] },
      }),
    );

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toThrow(
      'quantity must not be empty',
    );
  });

  it('surfaces per-offer validation reasons from details[]', async () => {
    mockPost.mockRejectedValue(
      makeAxiosError({
        data: { details: [{ reason: 'Selected pickup time slot is fully booked' }] },
      }),
    );

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toThrow(
      'Selected pickup time slot is fully booked',
    );
  });

  it('uses a plain string backend message when present', async () => {
    mockPost.mockRejectedValue(makeAxiosError({ data: { message: 'Insufficient stock' } }));

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toThrow('Insufficient stock');
  });

  it('rethrows a cancellation error unchanged (does not convert to a generic Error)', async () => {
    const cancelError = makeAxiosError({ code: 'ERR_CANCELED', message: 'canceled' });
    mockPost.mockRejectedValue(cancelError);

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toBe(cancelError);
  });

  it('wraps a non-axios thrown value into a real Error', async () => {
    mockPost.mockRejectedValue('boom');

    await expect(ordersService.createOrder(ORDER_DTO)).rejects.toThrow('boom');
  });
});

describe('ordersService.retryPayment', () => {
  it('returns a fresh payUrl', async () => {
    mockPost.mockResolvedValue(envelope({ payUrl: 'https://konnect.pay/retry' }));

    const result = await ordersService.retryPayment('order-1');

    expect(result.payUrl).toBe('https://konnect.pay/retry');
    expect(mockPost).toHaveBeenCalledWith('/orders/order-1/retry-payment', {}, expect.any(Object));
  });

  it('maps a backend failure to a readable Error', async () => {
    mockPost.mockRejectedValue(
      makeAxiosError({ data: { message: 'Order can no longer be paid' } }),
    );

    await expect(ordersService.retryPayment('order-1')).rejects.toThrow(
      'Order can no longer be paid',
    );
  });
});

describe('ordersService.checkPayment', () => {
  it('asks the server to check the payment, with no body when there is no outcome', async () => {
    mockPost.mockResolvedValue(envelope({ _id: 'order-1', status: 'pending_payment' }));

    const order = await ordersService.checkPayment('order-1');

    expect(order).toEqual({ _id: 'order-1', status: 'pending_payment' });
    expect(mockPost).toHaveBeenCalledWith('/orders/order-1/payment/check', {}, expect.any(Object));
  });

  it("sends outcome 'failed' after Konnect's fail page", async () => {
    mockPost.mockResolvedValue(envelope({ _id: 'order-1', status: 'expired' }));

    await ordersService.checkPayment('order-1', 'failed');

    expect(mockPost).toHaveBeenCalledWith(
      '/orders/order-1/payment/check',
      { outcome: 'failed' },
      expect.any(Object),
    );
  });

  it('passes the abort signal through', async () => {
    mockPost.mockResolvedValue(envelope({ _id: 'order-1' }));
    const controller = new AbortController();

    await ordersService.checkPayment('order-1', undefined, controller.signal);

    expect(mockPost.mock.calls[0]?.[2]).toEqual({ signal: controller.signal });
  });

  it('keeps the HTTP status on a refusal, so the caller can stop on "not your order"', async () => {
    mockPost.mockRejectedValue({
      ...(makeAxiosError({ data: { status: 404, message: 'Order not found' } }) as object),
      response: { status: 404, data: { status: 404, message: 'Order not found' } },
    });

    await expect(ordersService.checkPayment('order-1')).rejects.toMatchObject({
      message: 'Order not found',
      httpStatus: 404,
    });
  });

  it('marks no answer at all as a network failure, never as a refusal', async () => {
    mockPost.mockRejectedValue(makeAxiosError({ code: 'ECONNABORTED', message: 'timeout' }));

    const error = await ordersService.checkPayment('order-1').catch((e: unknown) => e);

    expect(error).toMatchObject({ isNetworkFailure: true });
    expect(error).not.toHaveProperty('httpStatus');
  });
});

describe('ordersService.confirmPickup', () => {
  it('preserves pickup error codes (PICKUP_ALREADY_DONE) for inline handling', async () => {
    mockPatch.mockRejectedValue(
      makeAxiosError({ data: { statusCode: 409, code: 'PICKUP_ALREADY_DONE', message: 'done' } }),
    );

    await expect(
      ordersService.confirmPickup('order-1', { pickupCode: '123456' }),
    ).rejects.toMatchObject({ code: 'PICKUP_ALREADY_DONE' });
  });
});

describe('ordersService.cancelOrder', () => {
  it('sends a reason the API accepts (5-500 chars) when the caller gives none', async () => {
    mockPatch.mockResolvedValue(envelope({ _id: 'order-1', status: 'cancelled' }));

    await ordersService.cancelOrder('order-1');

    const [url, body] = mockPatch.mock.calls[0] as [string, { reason: string }];
    expect(url).toBe('/orders/order-1/cancel');
    expect(body.reason.length).toBeGreaterThanOrEqual(5);
    expect(body.reason.length).toBeLessThanOrEqual(500);
  });

  it('keeps the backend code on a refusal so the screen can translate it', async () => {
    mockPatch.mockRejectedValue(
      makeAxiosError({ data: { status: 400, code: 'CANCEL_WINDOW_CLOSED', message: 'x' } }),
    );

    await expect(ordersService.cancelOrder('order-1')).rejects.toMatchObject({
      code: 'CANCEL_WINDOW_CLOSED',
    });
  });
});

/**
 * React Native's FormData streams file parts from their URI. Jest runs on
 * Node, whose FormData would stringify the part, so a recorder stands in.
 */
class RecordingFormData {
  parts: Array<[string, unknown]> = [];
  append(name: string, value: unknown) {
    this.parts.push([name, value]);
  }
}
const partsOf = (body: unknown) => (body as RecordingFormData).parts;
const realFormData = global.FormData;
beforeAll(() => {
  global.FormData = RecordingFormData as unknown as typeof FormData;
});
afterAll(() => {
  global.FormData = realFormData;
});

describe('ordersService.reportIssue', () => {
  const created = { id: 'i1', reason: 'food_safety', status: 'in_review', createdAt: '2026-10-21' };

  it('posts multipart with the reason, the text and the photo file', async () => {
    mockPost.mockResolvedValue(envelope(created));

    const result = await ordersService.reportIssue('order-1', {
      reason: 'food_safety' as never,
      description: 'Mouldy',
      photo: { uri: 'file:///p.jpg', type: 'image/jpeg', fileName: 'p.jpg' },
    });

    expect(result).toEqual(created);
    const [url, body, config] = mockPost.mock.calls[0] as [
      string,
      unknown,
      { headers: object; timeout: number },
    ];
    expect(url).toBe('/orders/order-1/issues');
    expect(config.headers).toEqual({ 'Content-Type': 'multipart/form-data' });
    // A photo upload gets a minute, not the 10 s JSON default, and not forever.
    expect(config.timeout).toBe(60_000);
    expect(ORDER_ISSUE_UPLOAD_TIMEOUT_MS).toBe(60_000);
    expect(partsOf(body)).toEqual([
      ['reason', 'food_safety'],
      ['description', 'Mouldy'],
      [
        'photo',
        expect.objectContaining({ uri: 'file:///p.jpg', name: 'p.jpg', type: 'image/jpeg' }),
      ],
    ]);
  });

  it('sends an Android "image/jpg" photo as image/jpeg', async () => {
    mockPost.mockResolvedValue(envelope(created));

    await ordersService.reportIssue('order-1', {
      reason: 'food_safety' as never,
      photo: { uri: 'content://media/7', type: 'image/jpg', fileName: 'IMG_7.jpg' },
    });

    expect(partsOf(mockPost.mock.calls[0]?.[1])).toEqual([
      ['reason', 'food_safety'],
      ['photo', expect.objectContaining({ type: 'image/jpeg' })],
    ]);
  });

  it.each([
    ['a timeout', 'ECONNABORTED', 'timeout of 60000ms exceeded'],
    ['no connection', 'ERR_NETWORK', 'Network Error'],
  ])('turns %s into the retryable network error', async (_label, code, message) => {
    mockPost.mockRejectedValue(makeAxiosError({ code, message }));

    const error = await ordersService
      .reportIssue('order-1', { reason: 'other' as never })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ isNetworkFailure: true });
    expect(orderIssueErrorKey(error)).toBe('orderIssue.errors.network');
  });

  it('keeps the HTTP status, so a 413 or 429 without a code is still told apart', async () => {
    mockPost.mockRejectedValue({
      isAxiosError: true,
      response: { status: 429, data: '<html>Too Many Requests</html>' },
      message: 'Request failed with status code 429',
      toJSON: () => ({}),
    });

    const error = await ordersService
      .reportIssue('order-1', { reason: 'other' as never })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ httpStatus: 429 });
    expect(orderIssueErrorKey(error)).toBe('orderIssue.errors.tooManyAttempts');
  });

  it('does not mark a refusal with a response as a network failure', async () => {
    mockPost.mockRejectedValue(makeAxiosError({ data: { status: 500, message: 'boom' } }));

    const error = await ordersService
      .reportIssue('order-1', { reason: 'other' as never })
      .catch((e: unknown) => e);

    expect(error).not.toHaveProperty('isNetworkFailure');
    expect(orderIssueErrorKey(error)).toBe('orderIssue.errors.generic');
  });

  it('sends only the reason when there is no text and no photo', async () => {
    mockPost.mockResolvedValue(envelope(created));

    await ordersService.reportIssue('order-1', { reason: 'shop_closed' as never, description: '' });

    expect(partsOf(mockPost.mock.calls[0]?.[1])).toEqual([['reason', 'shop_closed']]);
  });

  it.each(['ORDER_ISSUE_ALREADY_REPORTED', 'ORDER_ISSUE_PHOTO_INVALID'])(
    'keeps the %s code on a refusal',
    async code => {
      mockPost.mockRejectedValue(makeAxiosError({ data: { status: 409, code, message: 'x' } }));

      await expect(
        ordersService.reportIssue('order-1', { reason: 'other' as never }),
      ).rejects.toMatchObject({ code });
    },
  );
});

describe('ordersService.getIssue', () => {
  it('returns the report', async () => {
    const issue = { reason: 'other', status: 'in_review', createdAt: '2026-10-21' };
    mockGet.mockResolvedValue(envelope(issue));

    await expect(ordersService.getIssue('order-1')).resolves.toEqual(issue);
    expect(mockGet).toHaveBeenCalledWith('/orders/order-1/issue', {});
  });

  it.each([null, undefined])('returns null when the API answers data: %s', async data => {
    mockGet.mockResolvedValue(envelope(data));

    await expect(ordersService.getIssue('order-1')).resolves.toBeNull();
  });
});
