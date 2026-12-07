import type { CspReportDto } from '../../dto/csp-report.dto';
import { AppLoggerService } from '../../services/logger.service';
import type { SentryService } from '../../services/sentry.service';
import { CspReportController } from '../csp-report.controller';

type CspBody = NonNullable<CspReportDto['csp-report']>;

describe('CspReportController', () => {
  let captureMessage: jest.Mock;
  let security: jest.SpyInstance;
  let controller: CspReportController;

  beforeEach(() => {
    captureMessage = jest.fn();
    security = jest.spyOn(AppLoggerService.prototype, 'security').mockReturnValue('SEC-1');
    controller = new CspReportController({ captureMessage } as unknown as SentryService);
  });

  afterEach(() => jest.restoreAllMocks());

  const send = (body: CspBody | undefined): void =>
    controller.receiveReport({ 'csp-report': body } as CspReportDto);

  const loggedLine = (): string => security.mock.calls.at(-1)?.[0] as string;

  it.each([undefined, null])('logs a report with no body (%s) and alerts nobody', body => {
    send(body as unknown as CspBody);

    expect(loggedLine()).toMatch(/malformed or empty/);
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["script-src 'self'", 'script-src'],
    ["script-src-elem 'self' https://cdn.example", 'script-src'],
    ["object-src 'none'", 'object-src'],
    ["base-uri 'self'", 'base-uri'],
  ])('sends "%s" to Sentry, grouped under %s', (directive, critical) => {
    send({ 'violated-directive': directive, 'blocked-uri': 'https://evil.example/x.js' });

    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage).toHaveBeenCalledWith(
      `CSP violation: ${critical}`,
      'warning',
      { csp: expect.objectContaining({ directive, blockedUri: 'https://evil.example/x.js' }) },
      ['CSP_VIOLATION', critical],
    );
  });

  it.each(["img-src 'self'", "style-src 'self'", "connect-src 'self'"])(
    'logs "%s" without alerting: a misconfiguration, not an injection',
    directive => {
      send({ 'violated-directive': directive, 'blocked-uri': 'https://cdn.example/a.png' });

      expect(loggedLine()).toContain(directive);
      expect(captureMessage).not.toHaveBeenCalled();
    },
  );

  it('logs a report with no directive as unknown and alerts nobody', () => {
    send({ 'blocked-uri': 'inline' });

    expect(loggedLine()).toContain('CSP VIOLATION DETECTED: unknown');
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('keeps a token in a page URL out of both the log and Sentry', () => {
    send({
      'violated-directive': "script-src 'self'",
      'document-uri': 'https://toofreshtowaste.com/en/reset-password?token=SECRET#top',
      'blocked-uri': 'https://evil.example/x.js?k=SECRET',
      'source-file': 'https://toofreshtowaste.com/app.js#SECRET',
    });

    expect(loggedLine()).not.toContain('SECRET');
    expect(loggedLine()).toContain('Document: https://toofreshtowaste.com/en/reset-password |');
    const [, , context] = captureMessage.mock.calls[0] as [string, string, unknown];
    expect(JSON.stringify(context)).not.toContain('SECRET');
    expect(context).toEqual({
      csp: {
        directive: "script-src 'self'",
        blockedUri: 'https://evil.example/x.js',
        documentUri: 'https://toofreshtowaste.com/en/reset-password',
        sourceFile: 'https://toofreshtowaste.com/app.js',
      },
    });
  });

  it('writes unknown for an absent or empty URI', () => {
    send({ 'violated-directive': "object-src 'none'", 'blocked-uri': '' });

    expect(loggedLine()).toContain(
      'Blocked URI: unknown | Document: unknown | Source: unknown:?:?',
    );
  });

  it('groups two different policy strings of one directive into one issue', () => {
    send({ 'violated-directive': "script-src 'self' https://a.example" });
    send({ 'violated-directive': "script-src 'nonce-abc' https://b.example" });

    const fingerprints = captureMessage.mock.calls.map(call => (call as unknown[])[3]);
    expect(fingerprints).toEqual([
      ['CSP_VIOLATION', 'script-src'],
      ['CSP_VIOLATION', 'script-src'],
    ]);
  });
});
