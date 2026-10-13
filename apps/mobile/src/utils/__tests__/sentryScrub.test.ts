import { redactText, scrubBreadcrumb, scrubEvent, SENTRY_PRIVACY_OPTIONS } from '../sentryScrub';

import type { ErrorEvent } from '@sentry/react-native';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI1MDdmMWY3N2JjZjg2Y2Q3OTk0MzkwMTEifQ.c2lnbmF0dXJlLXZhbHVl';

describe('redactText', () => {
  it.each([
    [
      'a password-reset deep link',
      'foodwaste://reset-password?token=8f3a91c2d4e5&lang=fr',
      'foodwaste://reset-password?token=[redacted]&lang=fr',
    ],
    [
      'an e-mail verification link',
      'https://toofreshtowaste.com/verify-email?email=a%40b.tn&token=abc123',
      'https://toofreshtowaste.com/verify-email?email=[redacted]&token=[redacted]',
    ],
    ['an MFA code', '/auth/mfa/verify?code=123456', '/auth/mfa/verify?code=[redacted]'],
    ['a refresh token parameter', '?refresh_token=xyz&x=1', '?refresh_token=[redacted]&x=1'],
    ['a bearer JWT', `Authorization: Bearer ${JWT}`, 'Authorization: Bearer [jwt]'],
    [
      'an email address in a message',
      'Login failed for salem@example.tn on retry',
      'Login failed for [email] on retry',
    ],
  ])('removes %s', (_case, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it('leaves text with nothing sensitive unchanged', () => {
    const text = 'GET /offers?page=2&limit=20 failed with 503';
    expect(redactText(text)).toBe(text);
  });
});

describe('scrubBreadcrumb', () => {
  it('redacts sensitive data keys and the text of every other value', () => {
    const crumb = scrubBreadcrumb({
      category: 'navigation',
      message: 'opened foodwaste://reset-password?token=abc',
      data: { to: '/verify-email?token=abc', password: 'hunter2', status_code: 200 },
    });

    expect(crumb).toEqual({
      category: 'navigation',
      message: 'opened foodwaste://reset-password?token=[redacted]',
      data: { to: '/verify-email?token=[redacted]', password: '[redacted]', status_code: 200 },
    });
  });

  it('keeps a breadcrumb with no message or data as it is', () => {
    expect(scrubBreadcrumb({ category: 'ui.click' })).toEqual({ category: 'ui.click' });
  });
});

describe('scrubEvent', () => {
  const event = (overrides: Partial<ErrorEvent>): ErrorEvent =>
    ({ type: undefined, ...overrides }) as ErrorEvent;

  it('reduces the user to its id', () => {
    const clean = scrubEvent(
      event({ user: { id: 'u-1', email: 'a@b.tn', ip_address: '203.0.113.9', username: 'salem' } }),
    );

    expect(clean.user).toEqual({ id: 'u-1' });
  });

  it('drops a user that has no id', () => {
    const clean = scrubEvent(event({ user: { email: 'a@b.tn' } }));

    expect(clean).not.toHaveProperty('user');
  });

  it('drops request cookies and auth headers, and redacts the URL and query', () => {
    const clean = scrubEvent(
      event({
        request: {
          url: 'https://api.toofreshtowaste.com/auth/reset?token=abc',
          query_string: 'token=abc&page=1',
          cookies: { refresh_token: 'r' },
          headers: { Authorization: `Bearer ${JWT}`, Cookie: 'a=b', 'User-Agent': 'okhttp' },
        },
      }),
    );

    expect(clean.request).toEqual({
      url: 'https://api.toofreshtowaste.com/auth/reset?token=[redacted]',
      query_string: 'token=[redacted]&page=1',
      headers: { 'User-Agent': 'okhttp' },
    });
  });

  it('redacts the message, exception values, breadcrumbs and extra', () => {
    const clean = scrubEvent(
      event({
        message: 'refresh failed for a@b.tn',
        exception: { values: [{ type: 'Error', value: `bad token ${JWT}` }] },
        breadcrumbs: [{ message: '?token=abc' }],
        extra: { email: 'a@b.tn', screen: 'Login' },
      }),
    );

    expect(clean.message).toBe('refresh failed for [email]');
    expect(clean.exception?.values?.[0]?.value).toBe('bad token [jwt]');
    expect(clean.breadcrumbs?.[0]?.message).toBe('?token=[redacted]');
    expect(clean.extra).toEqual({ email: '[redacted]', screen: 'Login' });
  });

  it('keeps the stack trace and everything without personal data', () => {
    const frames = [{ filename: 'app.bundle', function: 'onPress', lineno: 10 }];
    const clean = scrubEvent(
      event({
        exception: {
          values: [{ type: 'TypeError', value: 'x is undefined', stacktrace: { frames } }],
        },
        tags: { screen: 'Checkout' },
      }),
    );

    expect(clean.exception?.values?.[0]?.stacktrace?.frames).toEqual(frames);
    expect(clean.tags).toEqual({ screen: 'Checkout' });
  });

  it('does not change the event it was given', () => {
    const original = event({ user: { id: 'u-1', email: 'a@b.tn' } });

    scrubEvent(original);

    expect(original.user).toEqual({ id: 'u-1', email: 'a@b.tn' });
  });
});

describe('SENTRY_PRIVACY_OPTIONS', () => {
  it('sends no default PII and scrubs every event and breadcrumb', () => {
    expect(SENTRY_PRIVACY_OPTIONS.sendDefaultPii).toBe(false);
    const sent = SENTRY_PRIVACY_OPTIONS.beforeSend({
      type: undefined,
      user: { id: 'u-1', email: 'a@b.tn' },
    } as ErrorEvent);
    expect(sent.user).toEqual({ id: 'u-1' });
    expect(SENTRY_PRIVACY_OPTIONS.beforeBreadcrumb({ message: '?token=abc' }).message).toBe(
      '?token=[redacted]',
    );
  });
});
