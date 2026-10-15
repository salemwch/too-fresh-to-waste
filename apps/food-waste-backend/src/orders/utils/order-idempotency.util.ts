import { createHash } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';

import { appError } from '../../common/errors';
import type { CreateOrderDto } from '../DTO/create-order.dto';

/**
 * Header a client sends so a retried POST /orders returns the order the first
 * attempt created instead of creating a second one (the IETF
 * "Idempotency-Key" header). Node lower-cases header names.
 */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

/** A UUID fits; so does any opaque token of URL-safe characters. */
const KEY_FORMAT = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The key from the header, or undefined when the client sent none (older app
 * versions: their requests behave exactly as before). A key that is present
 * but malformed is refused rather than ignored: ignoring it would silently
 * drop the duplicate protection the client asked for.
 */
export function parseIdempotencyKey(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  const key = value.trim();
  if (!KEY_FORMAT.test(key)) {
    throw new BadRequestException(appError('IDEMPOTENCY_KEY_INVALID'));
  }
  return key;
}

/** JSON with object keys sorted, so equal bodies hash equally whatever their key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * What the order is, as a hash: the bags and quantities, the shop, the pickup
 * slot and day, how it is paid, and how it is fulfilled. A key reused for a
 * different order is refused, because replaying the first one would hand back
 * something the customer did not ask for.
 *
 * Deliberately left out, so an honest retry is never refused:
 * - the time of day in `pickupDate`: the app sets it to "now + 2 minutes" each
 *   time it builds the request, so a retry a minute later carries a new one
 *   (the day still counts);
 * - `customerNotes` and `pickupInstructions`: editing a note before retrying
 *   does not make it another order. The replay returns the order as first
 *   placed.
 */
export function orderRequestFingerprint(dto: CreateOrderDto): string {
  const order = {
    items: [...dto.items]
      .map(item => ({ offerId: item.offerId, quantity: item.quantity }))
      .sort((a, b) => (a.offerId < b.offerId ? -1 : a.offerId > b.offerId ? 1 : 0)),
    establishmentId: dto.establishmentId,
    pickupTimeSlot: {
      startTime: dto.pickupTimeSlot.startTime,
      endTime: dto.pickupTimeSlot.endTime,
    },
    pickupDay: String(dto.pickupDate).slice(0, 10),
    paymentMethod: dto.paymentMethod,
    deliveryMode: dto.deliveryMode ?? 'pickup',
    deliveryAddress: dto.deliveryAddress ?? null,
  };
  return createHash('sha256').update(canonical(order)).digest('hex');
}

/** True for the unique-index violation on (customerId, idempotencyKey). */
export function isDuplicateIdempotencyKey(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { code, keyPattern } = error as { code?: unknown; keyPattern?: unknown };
  return (
    code === 11000 &&
    typeof keyPattern === 'object' &&
    keyPattern !== null &&
    'idempotencyKey' in keyPattern
  );
}
