/**
 * The one list both Sentry setups redact from the runtime environment.
 * They had drifted; these pin the secrets that must never reach an error
 * report, including the new access-token private key and a REDIS_URL that can
 * carry a password.
 */
import type { ConfigService } from '@nestjs/config';

import { SentryService } from '../../services/sentry.service';
import { isSensitiveEnvKey, redactSensitiveEnv } from '../sensitive-env-keys';

describe('isSensitiveEnvKey', () => {
  it.each([
    'DATABASE_URL',
    'REDIS_URL',
    'REDIS_PASSWORD',
    'JWT_SECRET',
    'JWT_REFRESH_SECRET',
    'JWT_ACCESS_PRIVATE_KEY',
    'COOKIE_SECRET',
    'RESEND_API_KEY',
    'KONNECT_API_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'FIREBASE_PRIVATE_KEY',
    'MONGO_DATABASE_URL',
    // Named by the review: every secret the code reads.
    'CSRF_SECRET',
    'PRIVACY_ENCRYPTION_KEY',
    'MFA_ENCRYPTION_KEY',
    'MFA_ENCRYPTION_KEY_PREVIOUS',
    'RECAPTCHA_SECRET_KEY',
    'MONGODB_URI',
    'RABBITMQ_URL',
    'GEOAPIFY_API_KEY',
    'GOOGLE_PLACES_API_KEY',
    'ADMIN_PASSWORD',
    'SEED_PASSWORD',
    'SENTRY_DSN',
    'GOOGLE_CLIENT_SECRET',
    'jwt_secret',
  ])('redacts %s', key => {
    expect(isSensitiveEnvKey(key)).toBe(true);
  });

  it.each([
    'JWT_ACCESS_PUBLIC_KEY',
    'REDIS_HOST',
    'NODE_ENV',
    'FRONTEND_URL',
    'PORT',
    'JWT_EXPIRES_IN',
  ])('leaves %s, which is not secret', key => {
    expect(isSensitiveEnvKey(key)).toBe(false);
  });
});

describe('redaction of the environment Sentry attaches', () => {
  const eventWith = (env: Record<string, unknown>) => ({ contexts: { runtime: { env } } });
  const runtimeEnv = (event: { contexts: { runtime: { env: Record<string, unknown> } } }) =>
    event.contexts.runtime.env;

  it('redacts every secret and keeps everything else', () => {
    const event = eventWith({
      REDIS_URL: 'rediss://default:secret@redis:6379',
      JWT_ACCESS_PRIVATE_KEY: 'pem-encoded-private-key',
      NODE_ENV: 'production',
      JWT_ACCESS_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----',
    });

    redactSensitiveEnv(event);

    expect(runtimeEnv(event)).toEqual({
      REDIS_URL: '[REDACTED]',
      JWT_ACCESS_PRIVATE_KEY: '[REDACTED]',
      NODE_ENV: 'production',
      JWT_ACCESS_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----',
    });
  });

  it('leaves an event with no runtime environment alone', () => {
    const event = { contexts: { os: { name: 'linux' } } };

    redactSensitiveEnv(event);

    expect(event).toEqual({ contexts: { os: { name: 'linux' } } });
  });

  it('is what SentryService runs before sending an event', () => {
    const service = new SentryService({ get: () => undefined } as unknown as ConfigService);
    const event = eventWith({ DATABASE_URL: 'mongodb+srv://user:pass@cluster', PORT: '3000' });

    const sent = (service as unknown as { beforeSend(e: unknown): typeof event | null }).beforeSend(
      event,
    );

    expect(sent && runtimeEnv(sent)).toEqual({ DATABASE_URL: '[REDACTED]', PORT: '3000' });
  });
});
