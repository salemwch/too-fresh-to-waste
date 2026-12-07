import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

import { SanitizationUtil } from '../utils/sanitization.util';

/**
 * Body fields kept exactly as typed, by request path: free text where a
 * person may legitimately write `<` and `>` ("I build with <React>"), which
 * tag stripping would silently delete before it was saved.
 *
 * Only for fields that are stored and shown as plain text. Every consumer of
 * one must escape it on output, and the field must never be rendered as HTML.
 * Today:
 * - careers `letter`: escaped in the team notification email
 *   (common/utils/escape-html.util), plain in its text part, not shown in any UI.
 *
 * Top-level string fields only. Keys are still checked, and every other field
 * of the request is sanitized as usual.
 */
const PLAIN_TEXT_BODY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  '/api/v1/careers/applications': ['letter'],
};

/** The exempt fields of this request's body that hold strings, untouched. */
function plainTextFields(req: Request, body: Record<string, unknown>): Record<string, string> {
  const path = req.originalUrl.split('?')[0] ?? '';
  const kept: Record<string, string> = {};
  for (const field of PLAIN_TEXT_BODY_FIELDS[path] ?? []) {
    const value = body[field];
    if (typeof value === 'string') {
      kept[field] = value;
    }
  }
  return kept;
}

/**
 * Strips markup from every string in a request body, and drops prototype
 * keys (`__proto__`, `constructor`, `prototype`) at any depth, before the
 * ValidationPipe sees it. Every route, except the excluded paths below.
 *
 * The body only. It used to rewrite the query and the route parameters as
 * well, and neither ever reached a controller on Express 5: `req.query` is a
 * getter that parses the URL again on every read, and the route parameters
 * are set by the router after this runs (both proved over HTTP, 2026-12-07).
 * A query value cannot carry a MongoDB operator because of the `simple`
 * query parser (`applyExpressSettings`), and query and route values are
 * checked where they are declared: DTOs in strict mode, `@ObjectIdParam` /
 * `@ObjectIdQuery`.
 */
@Injectable()
export class GlobalSanitizationMiddleware implements NestMiddleware {
  private readonly logger = new Logger(GlobalSanitizationMiddleware.name);

  constructor(private readonly sanitizationUtil: SanitizationUtil) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const startTime = Date.now();

    try {
      // Skip sanitization for health check and metrics endpoints
      if (this.isExcludedPath(req.path)) {
        return next();
      }

      let sanitizedFields = 0;
      let suspiciousDetected = false;

      // Sanitize request body
      const requestBody = req.body as unknown;
      if (requestBody !== null && requestBody !== undefined && typeof requestBody === 'object') {
        const plainText = plainTextFields(req, requestBody as Record<string, unknown>);
        const result = this.sanitizeBody(requestBody as Record<string, unknown>);
        req.body = { ...result.sanitized, ...plainText };
        sanitizedFields += result.fieldsModified;
        suspiciousDetected = suspiciousDetected || result.suspiciousDetected;
      }

      // Log suspicious activity
      if (suspiciousDetected) {
        const duration = Date.now() - startTime;
        this.logger.warn({
          message: 'Suspicious content sanitized',
          path: req.path,
          method: req.method,
          ip: req.ip,
          userAgent: req.get('User-Agent'),
          fieldsModified: sanitizedFields,
          durationMs: duration,
          timestamp: new Date().toISOString(),
        });
      }

      // Performance monitoring for slow sanitization
      const duration = Date.now() - startTime;
      if (duration > 100) {
        this.logger.debug({
          message: 'Slow sanitization detected',
          path: req.path,
          durationMs: duration,
          fieldsModified: sanitizedFields,
        });
      }

      next();
    } catch (error) {
      this.logger.error({
        message: 'Error in global sanitization middleware',
        error: error instanceof Error ? error.message : String(error),
        path: req.path,
        method: req.method,
      });

      // Continue processing even if sanitization fails
      // This prevents DoS through sanitization errors
      next();
    }
  }

  /**
   * Check if path should be excluded from sanitization
   * Health checks, metrics, and static assets don't need sanitization
   */
  private isExcludedPath(path: string): boolean {
    const excludedPaths = [
      '/health',
      '/metrics',
      '/api/v1/health',
      '/api/v1/metrics',
      '/api/v1/api-docs', // Swagger
      '/favicon.ico',
    ];

    return excludedPaths.some(excluded => path.startsWith(excluded));
  }

  /**
   * Sanitize request body recursively
   */
  private sanitizeBody(body: Record<string, unknown>): {
    sanitized: Record<string, unknown>;
    fieldsModified: number;
    suspiciousDetected: boolean;
  } {
    let fieldsModified = 0;
    let suspiciousDetected = false;

    const sanitize = (obj: unknown): unknown => {
      if (obj === null || obj === undefined) {
        return obj;
      }

      if (Array.isArray(obj)) {
        return obj.map(item => sanitize(item));
      }

      if (typeof obj === 'string') {
        const original = obj;
        const sanitized = this.sanitizationUtil.sanitizeText(obj);

        if (original !== sanitized) {
          fieldsModified++;
        }

        if (this.sanitizationUtil.containsSuspiciousContent(original)) {
          suspiciousDetected = true;
        }

        return sanitized;
      }

      if (typeof obj === 'object') {
        const sanitized: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
          // Sanitize keys to prevent prototype pollution
          const sanitizedKey = this.sanitizeKey(key);

          if (sanitizedKey) {
            sanitized[sanitizedKey] = sanitize(value);
          } else {
            // Dangerous key blocked
            suspiciousDetected = true;
            fieldsModified++;
          }
        }

        return sanitized;
      }

      return obj;
    };

    return {
      sanitized: sanitize(body) as Record<string, unknown>,
      fieldsModified,
      suspiciousDetected,
    };
  }

  /**
   * Sanitize object keys to prevent prototype pollution
   * @returns Sanitized key or empty string if dangerous
   */
  private sanitizeKey(key: string): string {
    // Block dangerous prototype pollution keys
    const dangerousKeys = ['__proto__', 'constructor', 'prototype'];

    if (dangerousKeys.includes(key)) {
      this.logger.warn(`Blocked dangerous object key: ${key}`);
      return '';
    }

    // Allow alphanumeric, underscore, hyphen, and dot
    const sanitized = key.replace(/[^a-zA-Z0-9_\-\.]/g, '');

    if (sanitized !== key) {
      this.logger.debug(`Sanitized key: ${key} -> ${sanitized}`);
    }

    return sanitized;
  }
}
