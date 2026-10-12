import { unwrapBackendResponse, unwrapBackendResponseSafe } from '../api.utils';

import type { ApiResponse } from '../../types/api.types';

/**
 * The envelope unwrapper. Every malformed shape is listed explicitly, because
 * the safe variant turns each of them into a silent default - so a shape that
 * is wrongly rejected never surfaces as an error anywhere.
 *
 * Not imported by any app today (mobile has its own `unwrapBackendResponse` in
 * `apps/mobile/src/services/apiClient.ts`), which is why the status-type
 * mismatch documented below has not broken anything yet.
 */

interface Res<T> {
  data: ApiResponse<T>;
}

/** Builds an axios-style `{ data: body }` with a body of any runtime shape. */
const response = <T = unknown>(body: unknown): Res<T> => ({ data: body }) as unknown as Res<T>;

const DEFAULT = Object.freeze({ fallback: true });

describe('unwrapBackendResponse', () => {
  describe('a well-formed envelope', () => {
    it('returns the payload by reference, not a copy', () => {
      const payload = { id: 'u1', name: 'Salem' };
      expect(
        unwrapBackendResponse(response({ status: 'success', message: 'ok', data: payload })),
      ).toBe(payload);
    });

    it.each([
      ['an array', [1, 2]],
      ['zero', 0],
      ['an empty string', ''],
      ['false', false],
      ['null', null],
    ])('returns %s as the payload rather than treating it as missing', (_label, data) => {
      expect(unwrapBackendResponse(response({ status: 'success', data }))).toBe(data);
    });

    it('returns undefined when the data key is present but undefined', () => {
      // `'data' in envelope` is what is checked, not the value.
      expect(
        unwrapBackendResponse(response({ status: 'success', data: undefined })),
      ).toBeUndefined();
    });

    it("returns the data of a status 'error' envelope without throwing", () => {
      // Current behaviour: status is only type-checked, never inspected.
      // Deciding what an error envelope means is left to the caller.
      expect(unwrapBackendResponse(response({ status: 'error', data: { reason: 'x' } }))).toEqual({
        reason: 'x',
      });
    });
  });

  describe('a numeric status - the envelope the backend actually sends', () => {
    it('is rejected, because the guard still expects a string status', () => {
      // Reported defect: ApiResponse.status is `number` (CLAUDE.md, api.types.ts)
      // and the backend sends e.g. 200, but this guard requires a string, so a
      // real response throws. Mobile's own copy checks `typeof status !==
      // 'number'`. Flip this test when the guard is corrected.
      expect(() =>
        unwrapBackendResponse(response({ status: 200, message: 'OK', data: { id: 1 } })),
      ).toThrow('Invalid response: status field is not a string');
    });
  });

  describe('a missing or non-object wrapper', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['a string (an HTML error page)', '<html>502</html>'],
      ['a number', 0],
      ['a boolean', true],
    ])('rejects %s with "missing data wrapper"', (_label, body) => {
      expect(() => unwrapBackendResponse(response(body))).toThrow(
        'Invalid response: missing data wrapper',
      );
    });

    it('throws a raw TypeError, not the descriptive error, when the response itself is absent', () => {
      // Current behaviour: `response.data` is read before any guard.
      expect(() => unwrapBackendResponse(null as unknown as Res<unknown>)).toThrow(TypeError);
      expect(() => unwrapBackendResponse(undefined as unknown as Res<unknown>)).toThrow(TypeError);
    });
  });

  describe('a malformed envelope', () => {
    it.each([
      ['no status field', { data: 1 }],
      ['a null status', { status: null, data: 1 }],
      ['an object status', { status: { code: 200 }, data: 1 }],
      ['an array body', [{ status: 'success', data: 1 }]],
      ['an empty object', {}],
    ])('rejects %s with the status error', (_label, body) => {
      expect(() => unwrapBackendResponse(response(body))).toThrow(
        'Invalid response: status field is not a string',
      );
    });

    it('rejects an envelope with no data key', () => {
      expect(() => unwrapBackendResponse(response({ status: 'success', message: 'ok' }))).toThrow(
        'Invalid response: missing data field',
      );
    });
  });

  describe('the context string', () => {
    it.each([
      ['missing data wrapper', null],
      ['status field is not a string', { data: 1 }],
      ['missing data field', { status: 'success' }],
    ])('is bracketed into the "%s" message', (reason, body) => {
      expect(() => unwrapBackendResponse(response(body), 'user profile')).toThrow(
        `Invalid response [user profile]: ${reason}`,
      );
    });

    it('is omitted entirely when empty, leaving no stray brackets', () => {
      let message = '';
      try {
        unwrapBackendResponse(response(null), '');
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('Invalid response: missing data wrapper');
    });

    it('does not affect the returned payload', () => {
      expect(unwrapBackendResponse(response({ status: 'success', data: 7 }), 'count')).toBe(7);
    });
  });
});

describe('unwrapBackendResponseSafe', () => {
  it('returns the payload of a well-formed envelope, not the default', () => {
    const payload = { a: 1 };
    expect(unwrapBackendResponseSafe(response({ status: 'success', data: payload }), DEFAULT)).toBe(
      payload,
    );
  });

  it('returns a null payload as null - null is a value, not a failure', () => {
    expect(
      unwrapBackendResponseSafe(response({ status: 'success', data: null }), DEFAULT),
    ).toBeNull();
  });

  it.each([
    ['a null wrapper', response(null)],
    ['a string wrapper', response('oops')],
    ['no status', response({ data: 1 })],
    ['no data key', response({ status: 'success' })],
    ['an absent response object', null as unknown as Res<unknown>],
  ])('returns the default for %s instead of throwing', (_label, res) => {
    expect(unwrapBackendResponseSafe(res, DEFAULT, 'settings')).toBe(DEFAULT);
  });

  it('silently returns the default for a real numeric-status envelope', () => {
    // Consequence of the defect above: every genuine backend response would be
    // replaced by the default, with no error to notice.
    expect(
      unwrapBackendResponseSafe(response({ status: 200, data: { real: true } }), DEFAULT),
    ).toBe(DEFAULT);
  });
});
