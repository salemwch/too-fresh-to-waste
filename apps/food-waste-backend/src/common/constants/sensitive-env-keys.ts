/**
 * Environment variables whose values never leave the process in an error
 * report. Sentry attaches the runtime environment to events; both places that
 * initialise Sentry (main.ts before Nest boots, SentryService after) redact
 * every variable this matches.
 *
 * Matched by what the name says it holds, case-insensitively, so a secret
 * added later is covered without anyone remembering this file. The two lists
 * this replaces had drifted and both missed REDIS_URL, CSRF_SECRET, the
 * encryption key and the API keys.
 */
const SECRET_NAME =
  /SECRET|PASSWORD|PASSWD|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY|ENCRYPTION_KEY|CREDENTIAL|DSN|SERVICE_ROLE_KEY/i;

/**
 * Connection strings that carry credentials, whatever the variable is called.
 * RABBITMQ_URL / AMQP_URL outlive the broker (removed 2026-10-26): a host's or
 * a developer's environment can still hold one, and Sentry attaches it whole.
 */
const CREDENTIAL_URL_NAME =
  /DATABASE_URL|MONGO(DB)?_URI|MONGO(DB)?_URL|REDIS_URL|RABBITMQ_URL|AMQP_URL/i;

/** True when a variable's name says it holds a secret or a credential-bearing URL. */
export function isSensitiveEnvKey(key: string): boolean {
  return SECRET_NAME.test(key) || CREDENTIAL_URL_NAME.test(key);
}

/**
 * Replaces, in place, every sensitive value in the runtime environment Sentry
 * attaches to an event. Both Sentry setups call this, so they cannot drift.
 */
export function redactSensitiveEnv(event: {
  contexts?: Record<string, Record<string, unknown> | undefined> | undefined;
}): void {
  const runtimeEnv = event.contexts?.['runtime']?.['env'];
  if (runtimeEnv === null || runtimeEnv === undefined || typeof runtimeEnv !== 'object') {
    return;
  }
  const env = runtimeEnv as Record<string, unknown>;
  for (const key of Object.keys(env)) {
    if (isSensitiveEnvKey(key)) {
      env[key] = '[REDACTED]';
    }
  }
}
