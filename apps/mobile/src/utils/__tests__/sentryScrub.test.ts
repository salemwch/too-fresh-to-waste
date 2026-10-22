import {
  isSensitiveKey,
  redactText,
  scrubBreadcrumb,
  scrubEvent,
  SENTRY_PRIVACY_OPTIONS,
} from '../sentryScrub';

import type { ErrorEvent, TransactionEvent } from '@sentry/react-native';

// A JWT-shaped value, built at run time so no token-shaped literal sits in the
// repository: the secret scanners in CI rightly flag one even in a test.
const base64Url = (value: string): string => Buffer.from(value).toString('base64url');
const JWT = [
  base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
  base64Url(JSON.stringify({ sub: 'test-user' })),
  base64Url('test-signature'),
].join('.');

describe('redactText', () => {
  it.each([
    [
      'a password-reset deep link',
      'toofreshtowaste://reset-password?token=8f3a91c2d4e5&lang=fr',
      'toofreshtowaste://reset-password?token=[redacted]&lang=fr',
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

  it.each([
    [
      'an encoded email under an innocent key',
      '/oauth?login_hint=a%40b.tn&x=1',
      '/oauth?login_hint=[email]&x=1',
    ],
    ['a percent-encoded email', 'GET /users?q=amira%40example.tn', 'GET /users?q=[email]'],
    ['an international phone', 'call +216 22 123 456 now', 'call [phone] now'],
    ['a parameter named in camel case', '?newPassword=x&ok=1', '?newPassword=[redacted]&ok=1'],
  ])('removes %s', (_case, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it('leaves text with nothing sensitive unchanged', () => {
    const text = 'GET /offers?page=2&limit=20 failed with 503';
    expect(redactText(text)).toBe(text);
  });
});

describe('isSensitiveKey', () => {
  it.each([
    'password',
    'newPassword',
    'confirm_password',
    'x-refresh-token',
    'idToken',
    'phoneNumber',
    'apiKey',
    'x-api-key',
    'email',
    'pickupCode',
    'code',
    'Cookie',
    'Authorization',
  ])('treats %s as sensitive', key => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each(['statusCode', 'countryCode', 'screen', 'orderId', 'url', 'method'])('keeps %s', key => {
    expect(isSensitiveKey(key)).toBe(false);
  });
});

describe('scrubBreadcrumb', () => {
  it('redacts sensitive data keys and the text of every other value', () => {
    const crumb = scrubBreadcrumb({
      category: 'navigation',
      message: 'opened toofreshtowaste://reset-password?token=abc',
      data: { to: '/verify-email?token=abc', password: 'hunter2', status_code: 200 },
    });

    expect(crumb).toEqual({
      category: 'navigation',
      message: 'opened toofreshtowaste://reset-password?token=[redacted]',
      data: { to: '/verify-email?token=[redacted]', password: '[redacted]', status_code: 200 },
    });
  });

  it('redacts at every depth, inside objects and arrays', () => {
    // A console breadcrumb keeps the logged arguments in data.arguments.
    const crumb = scrubBreadcrumb({
      category: 'console',
      data: {
        arguments: [
          'Login failed',
          { user: { newPassword: 'x', email: 'a@b.tn', screen: 'Login' } },
        ],
        logger: 'console',
      },
    });

    expect(crumb.data).toEqual({
      arguments: [
        'Login failed',
        { user: { newPassword: '[redacted]', email: '[redacted]', screen: 'Login' } },
      ],
      logger: 'console',
    });
  });

  it('refuses to send structure deeper than it reads', () => {
    let deep: Record<string, unknown> = { leaf: 'a@b.tn' };
    for (let i = 0; i < 12; i++) deep = { next: deep };

    const text = JSON.stringify(scrubBreadcrumb({ data: deep }).data);

    expect(text).not.toContain('a@b.tn');
    expect(text).toContain('[redacted]');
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

  it('visits contexts, tags, logentry, the request body, header values and mechanism data', () => {
    const clean = scrubEvent(
      event({
        contexts: { user_attributes: { phone: '+21622123456', plan: 'free' } },
        tags: { email: 'a@b.tn', screen: 'Checkout' },
        logentry: { message: 'reset for a@b.tn', params: ['a@b.tn'] },
        transaction: '/verify-email?token=abc',
        request: {
          data: { password: 'x', nested: { phoneNumber: '1' }, note: 'mail a@b.tn' },
          headers: { 'x-refresh-token': 'r', Referer: 'app://reset?token=abc' },
          query_string: [
            ['token', 'abc'],
            ['page', '2'],
          ],
        },
        exception: {
          values: [{ type: 'Error', mechanism: { type: 'generic', data: { email: 'a@b.tn' } } }],
        },
      }),
    );

    expect(clean.contexts).toEqual({ user_attributes: { phone: '[redacted]', plan: 'free' } });
    expect(clean.tags).toEqual({ email: '[redacted]', screen: 'Checkout' });
    expect(clean.logentry).toEqual({ message: 'reset for [email]', params: ['[email]'] });
    expect(clean.transaction).toBe('/verify-email?token=[redacted]');
    expect(clean.request?.data).toEqual({
      password: '[redacted]',
      nested: { phoneNumber: '[redacted]' },
      note: 'mail [email]',
    });
    expect(clean.request?.headers).toEqual({ Referer: 'app://reset?token=[redacted]' });
    expect(clean.request?.query_string).toEqual([
      ['token', '[redacted]'],
      ['page', '2'],
    ]);
    expect(clean.exception?.values?.[0]?.mechanism?.data).toEqual({ email: '[redacted]' });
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

describe('transactions', () => {
  it('scrubs span descriptions and data, so traced requests carry no token', () => {
    const transaction = {
      type: 'transaction',
      transaction: 'Login',
      spans: [
        {
          span_id: 's',
          trace_id: 't',
          start_timestamp: 0,
          description: 'GET https://api.toofreshtowaste.com/auth/verify?token=abc',
          data: { 'http.query': '?token=abc', 'http.method': 'GET' },
        },
      ],
    } as TransactionEvent;

    const clean = SENTRY_PRIVACY_OPTIONS.beforeSendTransaction(transaction);

    expect(clean.spans?.[0]?.description).toBe(
      'GET https://api.toofreshtowaste.com/auth/verify?token=[redacted]',
    );
    expect(clean.spans?.[0]?.data).toEqual({
      'http.query': '?token=[redacted]',
      'http.method': 'GET',
    });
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
