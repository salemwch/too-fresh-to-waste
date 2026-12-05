import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Keys that would switch an external client on. None may reach AppModule. */
const EXTERNAL_SWITCHES = [
  'SENTRY_DSN',
  'FIREBASE_SERVICE_ACCOUNT',
  'FIREBASE_SERVICE_ACCOUNT_PATH',
  'FIREBASE_PROJECT_ID',
  'SMS_ENABLED',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_PHONE_NUMBER',
] as const;

function placeholderSecret(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Makes importing AppModule safe in a spec, and returns what undoes it.
 *
 * Importing AppModule runs `ConfigModule.forRoot`, which reads `.env` from
 * the working directory and validates the environment. The developer's `.env`
 * holds live credentials, so this moves to an empty temporary directory (no
 * `.env` is read, on any machine), removes the keys that would turn an
 * external client on, and sets a placeholder for every required one.
 * `overrides` replace placeholders (the wiring spec's real test database).
 * Import AppModule only after calling this.
 */
export function isolateAppModuleEnv(overrides: Record<string, string> = {}): () => void {
  const savedEnv = { ...process.env };
  const savedCwd = process.cwd();
  const workDir = mkdtempSync(join(tmpdir(), 'wfa-app-module-'));
  process.chdir(workDir);

  for (const key of EXTERNAL_SWITCHES) {
    delete process.env[key];
  }
  Object.assign(process.env, {
    NODE_ENV: 'test',
    PROCESS_ROLE: 'api',
    // Never opened by an import; a graph that compiles gets the caller's override.
    DATABASE_URL: 'mongodb://127.0.0.1:1/app_module_placeholder',
    JWT_SECRET: placeholderSecret(),
    JWT_REFRESH_SECRET: placeholderSecret(),
    BACKEND_URL: 'http://127.0.0.1:3999',
    FRONTEND_URL: 'http://127.0.0.1:3001',
    RESEND_API_KEY: 're_placeholder',
    EMAIL_FROM_ADDRESS: 'noreply@example.com',
    GOOGLE_PLACES_API_KEY: 'placeholder',
    GEOAPIFY_API_KEY: 'placeholder',
    RECAPTCHA_SECRET_KEY: 'placeholder',
    KONNECT_API_KEY: 'placeholder',
    KONNECT_WALLET_ID: 'placeholder',
    SUPABASE_URL: 'https://placeholder.example.com',
    SUPABASE_SERVICE_ROLE_KEY: 'placeholder',
    // REDIS_HOST / REDIS_PORT / REDIS_PASSWORD come from the runner when a
    // graph is compiled (test-db-local.sh locally, the integration job in CI).
    ...overrides,
  });

  return () => {
    process.chdir(savedCwd);
    rmSync(workDir, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, savedEnv);
  };
}
