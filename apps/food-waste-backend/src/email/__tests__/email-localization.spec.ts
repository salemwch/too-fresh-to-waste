/**
 * Transactional email in the reader's language, rendered for real.
 *
 * The catalog (packages/email-templates/src/i18n/messages.ts) holds the words;
 * EmailService picks the language from User.preferences.language. These cases
 * pin language selection, the English fallback, directionality, and that a
 * translation cannot drop a placeholder (the link or the name) or a bold span.
 * Only the HTTP call to Resend is replaced.
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';

import {
  EMAIL_LOCALES,
  EMAIL_MESSAGES,
  emailDirection,
  type EmailLocale,
  type EmailMessages,
} from '@foodwaste/email-templates';

import type { User } from '../../users/schemas/user.schema';
import { EmailService } from '../email.service';

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
  EMAIL_FROM_NAME: 'Too Fresh To Waste',
  WEB_FRONTEND_URL: 'https://toofreshtowaste.com/',
};

interface SentPayload {
  to: string[];
  subject: string;
  html: string;
  text?: string;
}

const userIn = (language: string | undefined, overrides: Partial<User> = {}): User =>
  ({
    email: 'amira@example.tn',
    firstName: 'Amira',
    authProvider: 'local',
    ...(language !== undefined ? { preferences: { language } } : {}),
    ...overrides,
  }) as User;

/** The HTML's text as a reader sees it: no `<!-- -->` between text nodes, entities decoded. */
const prose = (html: string): string =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

/** Every string in a catalog entry, flattened with its path. */
function leaves(value: unknown, path = ''): Array<[string, string]> {
  if (typeof value === 'string') {
    return [[path, value]];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => leaves(item, `${path}[${index}]`));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

const placeholders = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();
const boldCount = (text: string): number => (text.match(/\*\*/g) ?? []).length;

describe('email catalog', () => {
  const english = new Map(leaves(EMAIL_MESSAGES.en));

  it.each(EMAIL_LOCALES.filter(l => l !== 'en'))(
    '%s has exactly the English keys, and no empty string',
    locale => {
      const translated = new Map(leaves(EMAIL_MESSAGES[locale]));

      expect([...translated.keys()].sort()).toEqual([...english.keys()].sort());
      for (const [path, text] of translated) {
        // Blank lines are deliberate spacers in the plain-text bodies.
        if (english.get(path) !== '') {
          expect({ path, empty: text.trim() === '' }).toEqual({ path, empty: false });
        }
      }
    },
  );

  it.each(EMAIL_LOCALES.filter(l => l !== 'en'))(
    '%s keeps every placeholder and bold span of the English copy',
    locale => {
      for (const [path, text] of leaves(EMAIL_MESSAGES[locale])) {
        const source = english.get(path) ?? '';
        expect({ path, placeholders: placeholders(text) }).toEqual({
          path,
          placeholders: placeholders(source),
        });
        expect({ path, bold: boldCount(text) }).toEqual({ path, bold: boldCount(source) });
      }
    },
  );

  it('writes Arabic right to left and the others left to right', () => {
    expect(EMAIL_LOCALES.map(emailDirection)).toEqual(['ltr', 'ltr', 'rtl']);
  });
});

describe('EmailService in the reader language', () => {
  let post: jest.Mock;

  const build = (): EmailService => {
    const configService = {
      get: (key: string, fallback?: string) => CONFIG[key] ?? fallback,
    } as unknown as ConfigService;
    return new EmailService(configService);
  };

  const sent = (): SentPayload => {
    const args = post.mock.calls[0] as [string, SentPayload] | undefined;
    if (!args) {
      throw new Error('nothing was sent');
    }
    return args[1];
  };

  beforeEach(() => {
    post = jest.fn().mockResolvedValue({ data: { id: 'msg_1' } });
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const SENDERS: Array<
    [string, (service: EmailService, locale: string | undefined) => Promise<boolean>, string]
  > = [
    [
      'verification',
      async (s, l) => {
        const sentOk = await s.sendVerificationEmail(userIn(l), 'tok-123');
        return sentOk;
      },
      '/verify-email?token=tok-123',
    ],
    [
      'welcome',
      async (s, l) => {
        const sentOk = await s.sendWelcomeEmail(userIn(l));
        return sentOk;
      },
      'https://toofreshtowaste.com',
    ],
    [
      'reset password',
      async (s, l) => {
        const sentOk = await s.sendPasswordResetEmail(userIn(l), 'tok-456');
        return sentOk;
      },
      '/reset-password?token=tok-456',
    ],
    [
      'OAuth sign-in hint',
      async (s, l) => {
        const sentOk = await s.sendOAuthSignInEmail(userIn(l, { authProvider: 'google' }));
        return sentOk;
      },
      '/login',
    ],
    [
      'Google linked',
      async (s, l) => {
        const sentOk = await s.sendGoogleLinkedEmail('amira@example.tn', 'Amira', l);
        return sentOk;
      },
      '',
    ],
  ];

  /** What each email must say in its body and subject, from the catalog of its locale. */
  const EXPECTED: Record<
    string,
    (m: EmailMessages) => { subject: string; body: string; firstLine: string }
  > = {
    verification: m => ({
      subject: m.verification.subject,
      body: m.verification.intro,
      firstLine: m.verification.text[0] ?? '',
    }),
    welcome: m => ({
      subject: m.welcome.subject,
      body: m.welcome.intro,
      firstLine: m.welcome.text[0] ?? '',
    }),
    'reset password': m => ({
      subject: m.resetPassword.subject,
      body: m.resetPassword.intro,
      firstLine: m.resetPassword.text[0] ?? '',
    }),
    'OAuth sign-in hint': m => ({
      subject: m.oauthSignIn.subject.replace('{provider}', 'Google'),
      body: m.oauthSignIn.instruction.replace('{provider}', 'Google'),
      firstLine: m.oauthSignIn.text[0] ?? '',
    }),
    'Google linked': m => ({
      subject: m.googleLinked.subject,
      body: m.googleLinked.body,
      firstLine: m.googleLinked.text[0] ?? '',
    }),
  };

  describe.each(SENDERS)('%s', (name, send, link) => {
    it.each(EMAIL_LOCALES)('says its own words in %s: subject, body and text', async locale => {
      await send(build(), locale);
      const expected = EXPECTED[name]?.(EMAIL_MESSAGES[locale]);

      expect(sent().subject).toBe(expected?.subject);
      expect(prose(sent().html)).toContain(expected?.body);
      expect(sent().text?.split('\n')[0]).toBe(expected?.firstLine.replace('{name}', 'Amira'));
    });

    it.each<[EmailLocale, 'ltr' | 'rtl']>([
      ['en', 'ltr'],
      ['fr', 'ltr'],
      ['ar', 'rtl'],
    ])('is written in %s, %s, with its link intact', async (locale, dir) => {
      await send(build(), locale);
      const { html, text, subject } = sent();

      expect(html).toContain(`lang="${locale}"`);
      expect(html).toContain(`dir="${dir}"`);
      expect(prose(html)).toContain(EMAIL_MESSAGES[locale].common.signOff);
      expect(subject).not.toMatch(/\{\w+\}/);
      expect(text).not.toMatch(/\{\w+\}|\*\*/);
      if (link) {
        expect(html).toContain(link);
        expect(text).toContain(link);
      }
    });

    it.each([
      ['no stored language', undefined],
      ['a language we do not write in', 'de'],
      ['an unexpected value', '<script>'],
    ])('falls back to English for %s', async (_label, language) => {
      await send(build(), language);

      expect(sent().html).toContain('lang="en"');
      expect(prose(sent().html)).toContain(EMAIL_MESSAGES.en.common.signOff);
    });
  });

  it('keeps the English verification email exactly as it was', async () => {
    await build().sendVerificationEmail(userIn(undefined), 'tok-123');

    expect(sent().subject).toBe('Verify your Too Fresh To Waste account');
    expect(sent().text).toBe(
      [
        'Hello Amira,',
        '',
        'Welcome to Too Fresh To Waste! Please verify your email address by visiting:',
        'https://toofreshtowaste.com/verify-email?token=tok-123',
        '',
        'This link expires in 24 hours.',
        '',
        "If you didn't create an account, please ignore this email.",
        '',
        'Best regards,',
        'The Too Fresh To Waste Team',
      ].join('\n'),
    );
  });

  it('greets a nameless Arabic reader without an English word', async () => {
    await build().sendPasswordResetEmail(userIn('ar', { firstName: '' }), 'tok');

    expect(prose(sent().html)).toContain(EMAIL_MESSAGES.ar.common.fallbackName);
    expect(prose(sent().html)).not.toContain('there');
  });

  it('keeps the link left to right inside an Arabic email', async () => {
    await build().sendPasswordResetEmail(userIn('ar'), 'tok-ltr');

    // The fallback URL block carries its own direction.
    expect(sent().html).toMatch(
      /direction:ltr[^>]*>https:\/\/toofreshtowaste\.com\/reset-password/,
    );
  });
});
