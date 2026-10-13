/**
 * Whether the API mounts Swagger UI, and so whether it may link to it.
 *
 * Decided here, in one tested place, because main.ts cannot be imported by a
 * test (it bootstraps on import) and the two used to be separate inline
 * branches there: Swagger stays off in production (it exposes the full schema
 * and its UI conflicts with the production CSP), and the root endpoint must
 * advertise the docs exactly where they are mounted, so production never links
 * to a 404 (audit F-21).
 *
 * NODE_ENV is validated to development | staging | production | test, with
 * development as the default (config/env.validation.ts).
 */
export function swaggerEnabledFor(nodeEnv: string | undefined): boolean {
  return (nodeEnv ?? 'development') !== 'production';
}
