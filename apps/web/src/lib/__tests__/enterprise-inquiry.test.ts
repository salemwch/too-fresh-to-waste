/**
 * `sendEnterpriseInquiry`'s failure contract, the one both inquiry forms read:
 * which fields a refusal names. `fetch` is mocked at the network boundary.
 */
import { EnterpriseInquiryError, sendEnterpriseInquiry } from '../enterprise-inquiry';

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const INQUIRY = {
  companyName: 'Monoprix',
  email: 'csr@monoprix.tn',
  firstName: 'Amira',
  lastName: 'Ben Salah',
  phone: '+216 20 000 000',
};

const refusal = (status: number, body: unknown) =>
  fetchMock.mockResolvedValue({ ok: false, status, json: async () => body });

const failure = async (): Promise<EnterpriseInquiryError> => {
  const error: unknown = await sendEnterpriseInquiry(INQUIRY).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EnterpriseInquiryError);
  return error as EnterpriseInquiryError;
};

it('names the inquiry fields a 400 lists, and only those', async () => {
  refusal(400, {
    code: 'VALIDATION_FAILED',
    errors: [
      { field: 'phone', code: 'VALIDATION_MAX_LENGTH', message: 'too long' },
      { field: 'website', code: 'VALIDATION_NOT_ALLOWED', message: 'not allowed' },
      { field: 'email', code: 'VALIDATION_EMAIL', message: 'invalid' },
    ],
  });

  const error = await failure();

  expect(error.status).toBe(400);
  expect(error.fields).toEqual(['phone', 'email']);
});

it.each([
  ['a 400 with a body that is not JSON', 400, undefined],
  ['a 429, whose body is not about fields', 429, { errors: [{ field: 'email', message: 'x' }] }],
  ['a 500', 500, { message: 'Internal error' }],
])('names no field for %s', async (_case, status, body) => {
  if (body === undefined) {
    fetchMock.mockResolvedValue({
      ok: false,
      status,
      json: async () => Promise.reject(new SyntaxError('Unexpected token <')),
    });
  } else refusal(status, body);

  const error = await failure();

  expect(error.status).toBe(status);
  expect(error.fields).toEqual([]);
});

it('passes a network failure through as the fetch error itself', async () => {
  const offline = new TypeError('Failed to fetch');
  fetchMock.mockRejectedValue(offline);

  await expect(sendEnterpriseInquiry(INQUIRY)).rejects.toBe(offline);
});
