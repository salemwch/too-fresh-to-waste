/**
 * GlobalSanitizationMiddleware's plain-text exemption, with the real
 * sanitizer: an applicant's letter keeps "<React>", everything else is still
 * stripped, and the exemption is exact about the path and the field.
 */
import { Logger } from '@nestjs/common';
import { type Request } from 'express';

import { SanitizationUtil } from '../../utils/sanitization.util';
import { GlobalSanitizationMiddleware } from '../global-sanitization.middleware';

const LETTER = 'I build with <Suspense> and <ErrorBoundary>, and I love a < b & c > d.';

function sanitize(url: string, body: Record<string, unknown>): Record<string, unknown> {
  const req = {
    originalUrl: url,
    path: url.split('?')[0],
    body,
    query: {},
    params: {},
    method: 'POST',
    ip: '127.0.0.1',
    headers: {},
    get: () => undefined,
  } as unknown as Request;
  const next = jest.fn();
  new GlobalSanitizationMiddleware(new SanitizationUtil()).use(req, {} as never, next);
  expect(next).toHaveBeenCalledTimes(1);
  return req.body as Record<string, unknown>;
}

describe('GlobalSanitizationMiddleware plain-text fields', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  it('keeps a careers letter exactly as typed, angle brackets included', () => {
    const body = sanitize('/api/v1/careers/applications', { letter: LETTER });

    expect(body['letter']).toBe(LETTER);
  });

  it('still strips tags from the other fields of the same request', () => {
    const body = sanitize('/api/v1/careers/applications', {
      letter: LETTER,
      name: '<b>Amira</b>',
    });

    expect(body['name']).toBe('Amira');
  });

  it('matches the path without its query string', () => {
    const body = sanitize('/api/v1/careers/applications?utm=x', { letter: LETTER });

    expect(body['letter']).toBe(LETTER);
  });

  it('strips a field named letter on any other route', () => {
    const body = sanitize('/api/v1/enterprise/inquiry', { letter: '<b>hi</b>' });

    expect(body['letter']).toBe('hi');
  });

  it('sanitizes the exempt field normally when it is not a string', () => {
    const body = sanitize('/api/v1/careers/applications', { letter: { text: '<b>hi</b>' } });

    expect(body['letter']).toEqual({ text: 'hi' });
  });
});
