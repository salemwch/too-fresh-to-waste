/**
 * The Sentry environment for every runtime (browser, Node.js, edge).
 *
 * NODE_ENV is `production` in every built deployment, previews included, so
 * preview errors used to be filed under `production` and could page as
 * production incidents. Vercel names the deployment's environment in
 * NEXT_PUBLIC_VERCEL_ENV (`production`, `preview` or `development`) when the
 * project exposes system environment variables. Anywhere it is absent (local
 * runs, tests, a project that does not expose it) NODE_ENV stands in, which is
 * what every runtime reported before.
 *
 * Both are read as direct `process.env.X` expressions on purpose: that is the
 * form Next.js replaces with its value when it builds the browser bundle. A
 * value reached through a variable (`const env = process.env; env.X`) is not
 * replaced, and is undefined in the browser.
 */
export function sentryEnvironment(): string | undefined {
  const vercelEnv = process.env.NEXT_PUBLIC_VERCEL_ENV;
  if (vercelEnv !== undefined && vercelEnv !== '') {
    return vercelEnv;
  }
  return process.env.NODE_ENV;
}
