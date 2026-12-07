import { Controller, Post, Body, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBody } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { Public } from '../decorators/public.decorator';
import { CspReportDto } from '../dto/csp-report.dto';
import { AppLoggerService } from '../services/logger.service';
import { SentryService } from '../services/sentry.service';

/**
 * CSP Violation Report Controller
 *
 * Receives and logs Content Security Policy violation reports from browsers;
 * the critical ones also go to Sentry.
 *
 * @rationale CSP reporting enables real-time monitoring of:
 * - XSS attack attempts
 * - Malicious script injection
 * - Configuration errors in CSP policy
 * - Third-party integration issues
 *
 * @security Public endpoint (no auth required) - browsers send these reports automatically
 * Rate-limited to prevent DoS attacks
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP#reporting_violations
 */
@ApiTags('Security')
@Controller('csp-report')
@UseGuards(ThrottlerGuard)
export class CspReportController {
  private readonly logger = new AppLoggerService();

  constructor(private readonly sentry: SentryService) {}

  /**
   * Receive CSP violation report from browser
   *
   * @param report CSP violation report payload
   * @returns 204 No Content (per CSP spec)
   *
   * @example
   * POST /api/v1/csp-report
   * Content-Type: application/csp-report
   * {
   *   "csp-report": {
   *     "document-uri": "https://example.com/page",
   *     "violated-directive": "script-src 'self'",
   *     "blocked-uri": "https://evil.com/malicious.js",
   *     "source-file": "https://example.com/page",
   *     "line-number": "12",
   *     "column-number": "5"
   *   }
   * }
   */
  @ApiOperation({
    summary: 'Receive CSP violation report',
    description:
      'Public endpoint for browsers to report Content Security Policy violations. Rate limited to 100 reports per minute per IP.',
  })
  @ApiBody({ type: CspReportDto, description: 'CSP violation report from browser' })
  @ApiResponse({ status: 204, description: 'Report received and logged successfully' })
  @ApiResponse({ status: 429, description: 'Too many reports - rate limit exceeded' })
  @Post()
  @Public() // CSP reports come from browsers, not authenticated users
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 100, ttl: 60000 } }) // 100 reports per minute per IP
  receiveReport(@Body() report: CspReportDto): void {
    const cspReport = report?.['csp-report'];

    // Guard against malformed or empty CSP reports
    if (cspReport === null || cspReport === undefined) {
      this.logger.security('CSP REPORT: Received malformed or empty report');
      return;
    }

    const directive = cspReport['violated-directive'] ?? 'unknown';
    const blockedUri = withoutQuery(cspReport['blocked-uri']);
    const documentUri = withoutQuery(cspReport['document-uri']);
    const sourceFile = withoutQuery(cspReport['source-file']);

    this.logger.security(
      `CSP VIOLATION DETECTED: ${directive} | Blocked URI: ${blockedUri} | ` +
        `Document: ${documentUri} | ` +
        `Source: ${sourceFile}:${cspReport['line-number'] ?? '?'}:${cspReport['column-number'] ?? '?'}`,
    );

    // The log keeps every report; Sentry hears only the directives an
    // injection would trip. The fingerprint is the matched directive, not the
    // browser's string, so a caller cannot open an issue per request.
    const critical = criticalDirectiveOf(directive);
    if (critical !== undefined) {
      this.sentry.captureMessage(
        `CSP violation: ${critical}`,
        'warning',
        { csp: { directive, blockedUri, documentUri, sourceFile } },
        ['CSP_VIOLATION', critical],
      );
    }
  }
}

/** Directives whose violation suggests an injection rather than a misconfiguration. */
const CRITICAL_DIRECTIVES = ['script-src', 'object-src', 'base-uri'] as const;

function criticalDirectiveOf(directive: string): (typeof CRITICAL_DIRECTIVES)[number] | undefined {
  return CRITICAL_DIRECTIVES.find(critical => directive.includes(critical));
}

/**
 * A report's URIs without their query or fragment: a page URL can carry a
 * token (a password-reset link), and neither the log nor Sentry may keep it.
 */
function withoutQuery(uri: string | undefined): string {
  return uri === undefined || uri === '' ? 'unknown' : (uri.split(/[?#]/, 1)[0] ?? 'unknown');
}
