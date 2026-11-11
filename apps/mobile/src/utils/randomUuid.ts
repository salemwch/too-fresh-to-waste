/**
 * A random UUID v4 (RFC 4122), for keys the API uses to recognise a retry:
 * the checkout's Idempotency-Key and a driver report's `clientReportId`.
 *
 * Hermes has no `crypto.randomUUID` and no `crypto.getRandomValues` of its own.
 * `react-native-get-random-values` installs the latter, backed by SecureRandom
 * (Android) and SecRandomCopyBytes (iOS); it is imported here so this module
 * never depends on another one having loaded it first. The storage key needs it
 * before anything renders, so a build without it does not start at all.
 */

import 'react-native-get-random-values';

type CryptoLike = { getRandomValues?: (array: Uint8Array) => Uint8Array };

export function randomUuidV4(): string {
  const cryptoApi = (globalThis as { crypto?: CryptoLike }).crypto;
  if (typeof cryptoApi?.getRandomValues !== 'function') {
    // Unreachable once the polyfill above has run. Never a Math.random id:
    // two drivers' reports or two customers' orders must not collide.
    throw new Error('crypto.getRandomValues is unavailable');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  // Version 4 in the high nibble of byte 6, RFC 4122 variant (10xx) in byte 8.
  bytes[6] = 0x40 + ((bytes[6] ?? 0) % 0x10);
  bytes[8] = 0x80 + ((bytes[8] ?? 0) % 0x40);
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
