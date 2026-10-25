/**
 * `REVIEW_CREATE_ERROR_CODES` (`@foodwaste/shared`) is every code
 * `POST /reviews` answers with; the apps map each one to their own copy
 * through a `Record` over it. This checks the list against the code: a code
 * thrown on the create path and missing from the list would reach the apps
 * as an unknown code (generic "could not submit"), and a listed code no
 * longer thrown is copy for nothing.
 *
 * A source read, because nothing else says which endpoint throws which code:
 * it reads the controller's and the service's `create`, and every
 * `this.<method>(` of the same file they call, and collects the
 * `appError('...')` and `code: '...'` codes in them. The imported helpers
 * create calls (review-highlights, recomputeEstablishmentReviewStats) throw
 * no coded error today; a new coded throw there would not be seen by this
 * scan. That each listed code is in the en / fr / ar catalogs is
 * `common/errors/__tests__/shared-error-codes.spec.ts`.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { REVIEW_CREATE_ERROR_CODES, REVIEW_CREATE_RATE_LIMIT_CODES } from '@foodwaste/shared';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import { ReviewsController } from '../reviews.controller';

const CONTROLLER = join(__dirname, '../reviews.controller.ts');
const SERVICE = join(__dirname, '../reviews.service.ts');

/** The body of a class method, from its signature to the closing brace at class indent. */
function methodBody(source: string, name: string): string | undefined {
  const start = new RegExp(
    String.raw`^ {2}(?:(?:private|public|protected)\s+)?(?:async\s+)?${name}\(`,
    'm',
  ).exec(source);
  if (start === null) {
    return undefined;
  }
  const rest = source.slice(start.index);
  const end = /\r?\n {2}\}\r?\n/.exec(rest);
  return end === null ? rest : rest.slice(0, end.index + end[0].length);
}

/** Codes thrown by `entry` and, transitively, by the same-file methods it calls. */
function thrownCodes(file: string, entry: string): Set<string> {
  const source = readFileSync(file, 'utf8');
  const codes = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const name = queue.pop() as string;
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    const body = methodBody(source, name);
    if (body === undefined) {
      continue;
    }
    for (const m of body.matchAll(/appError\(\s*['"]([A-Z0-9_]+)['"]/g)) {
      codes.add(m[1] as string);
    }
    for (const m of body.matchAll(/\bcode:\s*['"]([A-Z0-9_]+)['"]/g)) {
      codes.add(m[1] as string);
    }
    for (const m of body.matchAll(/\bthis\.(\w+)\(/g)) {
      queue.push(m[1] as string);
    }
  }
  return codes;
}

const THROWN = [
  ...new Set([...thrownCodes(CONTROLLER, 'create'), ...thrownCodes(SERVICE, 'create')]),
].sort();

const LISTED: readonly string[] = REVIEW_CREATE_ERROR_CODES;
const RATE_LIMIT: readonly string[] = REVIEW_CREATE_RATE_LIMIT_CODES;

describe('POST /reviews: the shared refusal list is what the create path throws', () => {
  it('the scan reads the create path (codes thrown first in it are found)', () => {
    // If a method could not be found the set would be empty and every case
    // below would pass for nothing.
    expect(THROWN).toEqual(
      expect.arrayContaining(['REVIEW_ORDER_REQUIRED', 'REVIEW_ALREADY_EXISTS', 'AUTH_REQUIRED']),
    );
  });

  it.each(THROWN)('%s (thrown) is in the shared list', code => {
    expect(LISTED).toContain(code);
  });

  it.each(LISTED.filter(code => !RATE_LIMIT.includes(code)))(
    '%s (listed) is still thrown there',
    code => {
      expect(THROWN).toContain(code);
    },
  );

  it('the rate-limit codes are the route guards, not the create path', () => {
    // RATE_LIMITED is RateLimitGuard's refusal; TOO_MANY_REQUESTS is the
    // global throttler's (client-error.ts maps every 429 to it).
    const guards = (Reflect.getMetadata(GUARDS_METADATA, ReviewsController.prototype.create) ??
      []) as unknown[];
    expect(guards).toContain(RateLimitGuard);
    expect([...RATE_LIMIT].sort()).toEqual(['RATE_LIMITED', 'TOO_MANY_REQUESTS']);
    expect(RATE_LIMIT.filter(code => THROWN.includes(code))).toEqual([]);
  });
});
