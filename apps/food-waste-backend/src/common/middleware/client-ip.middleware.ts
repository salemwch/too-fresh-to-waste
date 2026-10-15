import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

/**
 * Header names shared with the web app's middleware
 * (apps/web/src/lib/api-proxy-headers.ts). Lower-case, as Node stores them.
 */
export const CLIENT_IP_HEADER = 'x-tftw-client-ip';
export const PROXY_AUTH_HEADER = 'x-tftw-proxy-auth';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Constant-time comparison that does not leak the secret's length. */
function matchesSecret(candidate: string, secret: string): boolean {
  return timingSafeEqual(digest(candidate), digest(secret));
}

const single = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value.trim() : undefined;

/**
 * The visitor's address when the request came through our Vercel proxy.
 *
 * Production calls the API through a Vercel rewrite (NEXT_PUBLIC_API_URL is
 * `/api/v1`), so the connection Render sees comes from Vercel, and `trust
 * proxy` (main.ts) stops at that first public address. Every visitor then had
 * Vercel's egress address, and every IP-keyed limit (login attempts, the
 * careers and waitlist throttles) was shared across all of them.
 *
 * The web middleware forwards the address Vercel observed (Vercel overwrites
 * x-forwarded-for and x-real-ip, so a client cannot choose it) together with
 * a shared secret. This trusts that address only when the secret matches and
 * the value is a valid IP. Anything else changes nothing: `req.ip` stays what
 * Express resolved, so a direct caller forging the header gains nothing and a
 * missing secret is today's behaviour. Both headers are removed either way, so
 * the secret never reaches logs or handlers.
 *
 * Runs first, before anything reads `req.ip`.
 */
@Injectable()
export class ClientIpMiddleware implements NestMiddleware {
  private readonly logger = new Logger(ClientIpMiddleware.name);
  private readonly secret = process.env['TRUSTED_PROXY_SECRET'] ?? '';
  private announced = false;

  use(req: Request, _res: Response, next: NextFunction): void {
    const claimed = single(req.headers[CLIENT_IP_HEADER]);
    const auth = single(req.headers[PROXY_AUTH_HEADER]);
    delete req.headers[CLIENT_IP_HEADER];
    delete req.headers[PROXY_AUTH_HEADER];

    if (this.secret !== '' && claimed && auth && isIP(claimed) !== 0) {
      if (matchesSecret(auth, this.secret)) {
        // Shadows Express's prototype getters for this request only.
        Object.defineProperty(req, 'ip', { value: claimed, configurable: true, enumerable: true });
        Object.defineProperty(req, 'ips', {
          value: [claimed],
          configurable: true,
          enumerable: true,
        });
        if (!this.announced) {
          // Once per process: proof in the logs that the proxy hop is wired.
          this.announced = true;
          this.logger.log('Client address accepted from the authenticated web proxy');
        }
      }
    }

    next();
  }
}
