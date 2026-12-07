import type { Express } from 'express';

/**
 * The Express settings `main.ts` applies, in one place a test can apply too.
 *
 * - `trust proxy`: req.ip from X-Forwarded-For, walking back through every
 *   internal hop to the first public address. Naming the private ranges
 *   rather than a hop count: Render routes through more than one proxy, and
 *   `1` settled req.ip on the platform's own 10.x address, so every IP-keyed
 *   defence (rate limits, AuthSecurityService blocks) aimed at the load
 *   balancer. A spoofed X-Forwarded-For cannot beat it: Render appends the
 *   real peer at the edge, so the rightmost public entry is the one it saw.
 * - `x-powered-by` off: the framework is not advertised to scanners.
 * - `query parser` `simple` (Node's `querystring`, Express 5's default),
 *   stated so it cannot change unseen: a query value is a string, or a list
 *   of strings when its key repeats, never an object. `?status[$ne]=x`
 *   arrives as the key `status[$ne]`, so no query value can carry a MongoDB
 *   operator. `extended` (qs) would build `{ status: { $ne: 'x' } }`, and
 *   nothing else stops that: `GlobalSanitizationMiddleware` cannot rewrite
 *   req.query (a getter that parses again on every read in Express 5).
 *   `express-settings.spec.ts` fails if this changes.
 */
export function applyExpressSettings(expressApp: Express): void {
  expressApp.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  expressApp.disable('x-powered-by');
  expressApp.set('query parser', 'simple');
}
