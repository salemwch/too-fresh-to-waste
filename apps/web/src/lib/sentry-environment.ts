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

/** Hosts that only ever serve a build running on this machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The browser's environment: `local` for a page served from this machine,
 * otherwise the same answer as every other runtime.
 *
 * A production build run locally (`next start`, Lighthouse, the Playwright
 * visual suite on 127.0.0.1:3111) has NODE_ENV `production` and no Vercel
 * environment, so it was filed under `production`: its replays and Web Vitals
 * sat in the production data next to real visitors' (2026-10-19). The host is
 * the one thing that tells them apart, and only the browser knows it.
 */
export function sentryBrowserEnvironment(hostname: string): string | undefined {
  if (LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost')) {
    return 'local';
  }
  return sentryEnvironment();
}
