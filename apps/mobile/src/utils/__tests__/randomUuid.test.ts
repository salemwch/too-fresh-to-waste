/**
 * The UUID v4 behind the checkout's Idempotency-Key and a driver report's
 * clientReportId. The API validates both as v4 (`@IsUUID('4')` for reports),
 * so the version and variant bits are asserted, not only the shape. With no
 * secure random source it throws rather than make a guessable id.
 */

import { randomUuidV4 } from '../randomUuid';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('randomUuidV4', () => {
  it('is a v4 UUID with the RFC 4122 variant', () => {
    for (let i = 0; i < 200; i += 1) expect(randomUuidV4()).toMatch(UUID_V4);
  });

  it('sets the bits whatever the random bytes are', () => {
    for (const fill of [0x00, 0xff]) {
      const spy = jest
        .spyOn(globalThis.crypto, 'getRandomValues')
        .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
          if (array instanceof Uint8Array) array.fill(fill);
          return array;
        });
      expect(randomUuidV4()).toMatch(UUID_V4);
      spy.mockRestore();
    }
  });

  it('never repeats across many calls', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => randomUuidV4()));
    expect(ids.size).toBe(1000);
  });

  it('refuses without crypto.getRandomValues instead of falling back', () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(() => randomUuidV4()).toThrow('crypto.getRandomValues is unavailable');
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });
});
