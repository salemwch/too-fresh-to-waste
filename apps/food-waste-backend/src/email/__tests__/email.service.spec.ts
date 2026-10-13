import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosError, AxiosHeaders, AxiosInstance } from 'axios';

import type { User } from '../../users/schemas/user.schema';
import { EmailService } from '../email.service';

/**
 * EmailService with the real @foodwaste/email-templates rendered through
 * @react-email/render; only the HTTP call to Resend is replaced.
 *
 * Every other suite mocks EmailService whole, so before this file nothing ran
 * a template: a template that threw, lost its link, or stopped escaping a
 * user's name would have passed the suite (audit F-15). The reset and
 * verification links are the part that matters most - they are the only way
 * into those flows.
 */

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
  EMAIL_FROM_NAME: 'Too Fresh To Waste',
  WEB_FRONTEND_URL: 'https://toofreshtowaste.com/',
};

interface SentPayload {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text?: string;
  headers: { 'Idempotency-Key': string; 'X-Mailer': string };
}

const user = (overrides: Partial<User> = {}): User =>
  ({ email: 'amira@example.tn', firstName: 'Amira', authProvider: 'local', ...overrides }) as User;

/** The HTML without the `<!-- -->` React puts between adjacent text nodes. */
const prose = (html: string): string => html.replace(/<!-- -->/g, '');

const axiosFailure = (status: number): AxiosError =>
  new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_RESPONSE',
    undefined,
    undefined,
    {
      status,
      statusText: '',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {},
    },
  );

describe('EmailService', () => {
  let post: jest.Mock;
  let delay: jest.SpyInstance;

  const build = (config: Record<string, string | undefined> = CONFIG): EmailService => {
    const configService = {
      get: (key: string, fallback?: string) => config[key] ?? fallback,
    } as unknown as ConfigService;
    return new EmailService(configService);
  };

  const sent = (call = 0): SentPayload => {
    const args = post.mock.calls[call] as [string, SentPayload] | undefined;
    if (!args) {
      throw new Error(`no POST number ${call}`);
    }
    return args[1];
  };

  beforeEach(() => {
    post = jest.fn().mockResolvedValue({ data: { id: 'msg_1' } });
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);
    delay = jest
      .spyOn(EmailService.prototype as unknown as { delay(ms: number): Promise<void> }, 'delay')
      .mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  describe('configuration', () => {
    it.each([undefined, '', '   '])('refuses to start with RESEND_API_KEY %p', apiKey => {
      expect(() => build({ ...CONFIG, RESEND_API_KEY: apiKey })).toThrow(
        'RESEND_API_KEY is required for Resend email delivery',
      );
    });

    it('sends nothing without a sender address, rather than a mail with no From', async () => {
      const service = build({ ...CONFIG, EMAIL_FROM_ADDRESS: undefined });

      await expect(service.sendPasswordResetEmail(user(), 'tok')).rejects.toThrow(
        'EMAIL_FROM_ADDRESS is required',
      );
      expect(post).not.toHaveBeenCalled();
    });

    it('builds links on the configured frontend without a doubled slash', async () => {
      await build().sendPasswordResetEmail(user(), 'tok');

      expect(sent().text).toContain('https://toofreshtowaste.com/reset-password?token=tok');
    });

    it('falls back to the local frontend when WEB_FRONTEND_URL is blank', async () => {
      await build({ ...CONFIG, WEB_FRONTEND_URL: '  ' }).sendPasswordResetEmail(user(), 'tok');

      expect(sent().text).toContain('http://localhost:3001/reset-password?token=tok');
    });
  });

  describe('templates, rendered for real', () => {
    // A token with every character that would break the query string if it
    // were not encoded.
    const TOKEN = 'a+b/c=d&e';
    const ENCODED = encodeURIComponent(TOKEN);

    it.each([
      {
        name: 'password reset',
        send: async (s: EmailService) => {
          const ok = await s.sendPasswordResetEmail(user(), TOKEN);
          return ok;
        },
        subject: 'Reset your Too Fresh To Waste password',
        link: `https://toofreshtowaste.com/reset-password?token=${ENCODED}`,
      },
      {
        name: 'email verification',
        send: async (s: EmailService) => {
          const ok = await s.sendVerificationEmail(user(), TOKEN);
          return ok;
        },
        subject: 'Verify your Too Fresh To Waste account',
        link: `https://toofreshtowaste.com/verify-email?token=${ENCODED}`,
      },
      {
        name: 'welcome',
        send: async (s: EmailService) => {
          const ok = await s.sendWelcomeEmail(user());
          return ok;
        },
        subject: 'Welcome to Too Fresh To Waste — Account Verified!',
        link: 'https://toofreshtowaste.com',
      },
      {
        name: 'OAuth sign-in hint',
        send: async (s: EmailService) => {
          const ok = await s.sendOAuthSignInEmail(user({ authProvider: 'google' }));
          return ok;
        },
        subject: 'Sign in to Too Fresh To Waste with Google',
        link: 'https://toofreshtowaste.com/login',
      },
    ])('$name: one mail to the user, the link in both the HTML and the text', async c => {
      const ok = await c.send(build());

      expect(ok).toBe(true);
      expect(post).toHaveBeenCalledTimes(1);
      const mail = sent();
      expect(mail.to).toEqual(['amira@example.tn']);
      expect(mail.from).toBe('Too Fresh To Waste <no-reply@toofreshtowaste.com>');
      expect(mail.subject).toBe(c.subject);
      expect(mail.html).toMatch(/^<!DOCTYPE html/);
      expect(mail.html).toContain(`href="${c.link.replace(/&/g, '&amp;')}"`);
      expect(mail.text).toContain(c.link);
      expect(mail.html).toContain('Amira');
    });

    it('Google linked: renders and goes to the given address', async () => {
      const ok = await build().sendGoogleLinkedEmail('amira@example.tn', 'Amira');

      expect(ok).toBe(true);
      expect(sent().html).toMatch(/^<!DOCTYPE html/);
      expect(sent().html).toContain('Amira');
      expect(sent().subject).toBe('Google Sign-In linked to your Too Fresh To Waste account');
      const html = prose(sent().html);
      expect(html).toContain('has been linked to Google Sign-In');
      expect(html).toContain('If you did not initiate this, please contact our support team');
    });

    // The window a link stays valid is security copy: the HTML must say what
    // the tokens actually allow, and the plain-text part must agree with it.
    it.each([
      ['password reset', 'sendPasswordResetEmail', '1 hour'],
      ['email verification', 'sendVerificationEmail', '24 hours'],
    ] as const)('%s states that the link expires in %s', async (_name, method, window) => {
      await build()[method](user(), 'tok');

      expect(prose(sent().html)).toContain(`<strong>${window}</strong>`);
      expect(sent().text).toContain(`expires in ${window}`);
    });

    it('OAuth sign-in hint names Google in the HTML and the text', async () => {
      await build().sendOAuthSignInEmail(user({ authProvider: 'google' }));

      expect(prose(sent().html)).toContain('Sign in with Google');
      expect(prose(sent().html)).toContain('<strong>Google Sign-In</strong>');
      expect(sent().text).toContain('sign in with Google');
    });

    it('escapes markup in a name the user chose, in every template', async () => {
      const name = '<img src=x onerror=alert(1)>';
      const service = build();
      const mischief = user({ firstName: name });

      await service.sendPasswordResetEmail(mischief, 'tok');
      await service.sendVerificationEmail(mischief, 'tok');
      await service.sendWelcomeEmail(mischief);
      await service.sendOAuthSignInEmail(mischief);
      await service.sendGoogleLinkedEmail('amira@example.tn', name);

      expect(post).toHaveBeenCalledTimes(5);
      for (const [, mail] of post.mock.calls as [string, SentPayload][]) {
        expect(mail.html).not.toContain('<img src=x');
        expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      }
    });

    it('greets a user with no first name as "there"', async () => {
      await build().sendPasswordResetEmail(user({ firstName: '' }), 'tok');

      expect(sent().text).toMatch(/^Hello there,/);
      expect(sent().html).toContain('there');
    });

    it.each([
      ['facebook', 'Facebook'],
      ['apple', 'Apple'],
    ])('OAuth sign-in hint names %s as %s', async (provider, label) => {
      await build().sendOAuthSignInEmail(user({ authProvider: provider as User['authProvider'] }));

      expect(sent().subject).toBe(`Sign in to Too Fresh To Waste with ${label}`);
      expect(prose(sent().html)).toContain(`Sign in with ${label}`);
      expect(sent().text).toContain(`sign in with ${label}`);
    });
  });

  describe('delivery', () => {
    it('retries a retryable failure with backoff, under one idempotency key', async () => {
      post
        .mockRejectedValueOnce(axiosFailure(503))
        .mockRejectedValueOnce(axiosFailure(429))
        .mockResolvedValueOnce({ data: { id: 'msg_2' } });

      const ok = await build().sendPasswordResetEmail(user(), 'tok');

      expect(ok).toBe(true);
      expect(post).toHaveBeenCalledTimes(3);
      expect(delay.mock.calls).toEqual([[1000], [2000]]);
      // Resend deduplicates on this header, so a retry after a timeout that
      // did deliver must not send a second mail.
      const keys = new Set([0, 1, 2].map(i => sent(i).headers['Idempotency-Key']));
      expect(keys.size).toBe(1);
      expect([...keys][0]).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('gives up after three attempts and reports failure', async () => {
      post.mockRejectedValue(axiosFailure(500));

      const ok = await build().sendPasswordResetEmail(user(), 'tok');

      expect(ok).toBe(false);
      expect(post).toHaveBeenCalledTimes(3);
    });

    it('does not retry a request Resend refused', async () => {
      post.mockRejectedValue(axiosFailure(422));

      const ok = await build().sendPasswordResetEmail(user(), 'tok');

      expect(ok).toBe(false);
      expect(post).toHaveBeenCalledTimes(1);
      expect(delay).not.toHaveBeenCalled();
    });

    it('uses a new idempotency key for each mail', async () => {
      const service = build();

      await service.sendPasswordResetEmail(user(), 'tok');
      await service.sendPasswordResetEmail(user(), 'tok');

      expect(sent(0).headers['Idempotency-Key']).not.toBe(sent(1).headers['Idempotency-Key']);
    });

    it('sends nothing when there is no recipient', async () => {
      const ok = await build().sendEmail({
        to: undefined as unknown as string,
        subject: 's',
        html: 'h',
      });

      expect(ok).toBe(false);
      expect(post).not.toHaveBeenCalled();
    });
  });
});
