/**
 * Transactional email in the reader's language, rendered for real.
 *
 * The catalog (packages/email-templates/src/i18n/messages.ts) holds the words;
 * EmailService picks the language from User.preferences.language. These cases
 * pin language selection, the English fallback, directionality, and that a
 * translation cannot drop a placeholder (the link or the name) or a bold span.
 * Only the HTTP call to Resend is replaced.
 */
import { readFileSync } from 'node:fs';

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';

import {
  EMAIL_LOCALES,
  EMAIL_MESSAGES,
  emailDirection,
  formatEmailDateTime,
  MFA_CHANGES,
  mfaChangeCopy,
  mfaChangeSignsOut,
  type EmailLocale,
  type EmailMessages,
  type MfaChange,
} from '@foodwaste/email-templates';
import { SUPPORT_EMAIL, UserRole } from '@foodwaste/shared';

import { repoPath } from '../../../test/helpers/repo-path';
import type { User } from '../../users/schemas/user.schema';
import { EmailService } from '../email.service';

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
  EMAIL_FROM_NAME: 'Too Fresh To Waste',
  WEB_FRONTEND_URL: 'https://toofreshtowaste.com/',
};

/** 2026-11-10 13:05 UTC: 14:05 in Tunis (UTC+1, no daylight saving). */
const CHANGED_AT = new Date('2026-11-10T13:05:00.000Z');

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

/** Every `href` in the HTML, entities decoded. */
const hrefs = (html: string): string[] =>
  [...html.matchAll(/href="([^"]*)"/g)].map(([, href = '']) => href.replace(/&amp;/g, '&'));

/** Every http(s) URL in a plain-text body. */
const urlsIn = (text: string): string[] => text.match(/https?:\/\/[^\s<>"]+/g) ?? [];

/** The language a website link names: its `lang` query, or its first path segment. */
function localeOfLink(url: string): string | null {
  const parsed = new URL(url);
  return parsed.searchParams.get('lang') ?? parsed.pathname.split('/')[1] ?? null;
}

/** The mobile app's own copy, for the names of its screens. */
const mobileMessages = (locale: EmailLocale): { navigation: { security: string } } =>
  JSON.parse(readFileSync(repoPath(`apps/mobile/src/i18n/locales/${locale}.json`), 'utf8')) as {
    navigation: { security: string };
  };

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

  /**
   * Each email's link to the website, in the reader's language: the paths the
   * app opens itself stay at the root with `?lang=`, every other page is under
   * `/{locale}`. `null`: the email has no link.
   */
  type LinkFor = ((locale: EmailLocale) => string) | null;
  const WEB = 'https://toofreshtowaste.com';

  const SENDERS: Array<
    [string, (service: EmailService, locale: string | undefined) => Promise<boolean>, LinkFor]
  > = [
    [
      'verification',
      async (s, l) => {
        const sentOk = await s.sendVerificationEmail(userIn(l), 'tok-123');
        return sentOk;
      },
      l => `${WEB}/verify-email?token=tok-123&lang=${l}`,
    ],
    [
      'welcome',
      async (s, l) => {
        const sentOk = await s.sendWelcomeEmail(userIn(l));
        return sentOk;
      },
      l => `${WEB}/${l}`,
    ],
    [
      'reset password',
      async (s, l) => {
        const sentOk = await s.sendPasswordResetEmail(userIn(l), 'tok-456');
        return sentOk;
      },
      l => `${WEB}/reset-password?token=tok-456&lang=${l}`,
    ],
    [
      'OAuth sign-in hint',
      async (s, l) => {
        const sentOk = await s.sendOAuthSignInEmail(userIn(l, { authProvider: 'google' }));
        return sentOk;
      },
      l => `${WEB}/login?lang=${l}`,
    ],
    [
      'Google linked',
      async (s, l) => {
        const sentOk = await s.sendGoogleLinkedEmail('amira@example.tn', 'Amira', l);
        return sentOk;
      },
      null,
    ],
    ...MFA_CHANGES.map(
      (change): [string, (s: EmailService, l: string | undefined) => Promise<boolean>, LinkFor] => [
        `two-step ${change}`,
        async (s, l) => {
          const sentOk = await s.sendMfaChangedEmail(
            userIn(l),
            change,
            CHANGED_AT,
            mfaChangeSignsOut(change),
          );
          return sentOk;
        },
        l => `${WEB}/${l}/forgot-password`,
      ],
    ),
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
    ...Object.fromEntries(
      MFA_CHANGES.map(change => [
        `two-step ${change}`,
        (m: EmailMessages) => ({
          subject: mfaChangeCopy(m, change).subject,
          body: mfaChangeCopy(m, change).body,
          firstLine: m.mfaChanged.greeting,
        }),
      ]),
    ),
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
        expect(hrefs(html)).toContain(link(locale));
        expect(urlsIn(text ?? '')).toContain(link(locale));
      }
    });

    it.each(EMAIL_LOCALES)(
      'in %s, every link to the website carries that language',
      async locale => {
        await send(build(), locale);
        const { html, text = '' } = sent();
        const links = [...hrefs(html), ...urlsIn(text)].filter(url => url.startsWith(WEB));

        expect(links.length > 0).toBe(link !== null);
        for (const url of links) {
          expect({ url, locale: localeOfLink(url) }).toEqual({ url, locale });
        }
      },
    );

    it.each([
      ['no stored language', undefined],
      ['a language we do not write in', 'de'],
      ['an unexpected value', '<script>'],
    ])('falls back to English for %s', async (_label, language) => {
      await send(build(), language);

      expect(sent().html).toContain('lang="en"');
      expect(prose(sent().html)).toContain(EMAIL_MESSAGES.en.common.signOff);
      if (link) {
        expect(hrefs(sent().html)).toContain(link('en'));
      }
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
        'https://toofreshtowaste.com/verify-email?token=tok-123&lang=en',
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

describe('the two-step change email', () => {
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

  it.each<[EmailLocale, string]>([
    ['en', '10 November 2026 at 14:05'],
    ['fr', '10 novembre 2026 à 14:05'],
    ['ar', '10 نوفمبر 2026'],
  ])('says when, in Tunis time, as a %s reader writes it', (locale, expected) => {
    expect(formatEmailDateTime(CHANGED_AT, locale)).toContain(expected);
    expect(formatEmailDateTime(CHANGED_AT, locale)).toContain('14:05');
  });

  it('writes the Arabic time in Latin digits', () => {
    expect(formatEmailDateTime(CHANGED_AT, 'ar')).not.toMatch(/[٠-٩]/);
  });

  it.each<[MfaChange, boolean]>([
    ['enabled', true],
    ['enabled', false],
    ['disabled', true],
    ['disabled', false],
    ['backup-codes', false],
  ])(
    '%s: the time, the support address, the reset link in the reader language; the sign-out line only when sessions were signed out (%s)',
    async (change, signedOut) => {
      for (const locale of ['en', 'fr', 'ar'] as const) {
        post.mockClear();
        await build().sendMfaChangedEmail(userIn(locale), change, CHANGED_AT, signedOut);
        const m = EMAIL_MESSAGES[locale].mfaChanged;
        const time = formatEmailDateTime(CHANGED_AT, locale);
        const { html, text = '' } = sent();

        expect(sent().to).toEqual(['amira@example.tn']);
        for (const body of [prose(html), text]) {
          expect(body).toContain(m.when.replace('{time}', time));
          expect(body).toContain(SUPPORT_EMAIL);
          expect(body).toContain(`https://toofreshtowaste.com/${locale}/forgot-password`);
          expect(body.includes(m.signedOut)).toBe(signedOut);
        }
        expect(prose(html)).toContain(m.button);
      }
    },
  );

  it('keeps the English plain text exactly, line by line', async () => {
    await build().sendMfaChangedEmail(userIn('en'), 'disabled', CHANGED_AT, true);

    expect(sent().subject).toBe('Two-step verification is off for your Too Fresh To Waste account');
    expect(sent().text).toBe(
      [
        'Hi Amira,',
        '',
        'Two-step verification was turned off for your account. Signing in no longer asks for a code.',
        `This happened on ${formatEmailDateTime(CHANGED_AT, 'en')} (Tunis time).`,
        'For your security, every other device signed in to your account was signed out.',
        '',
        'Was this not you? Reset your password now, then contact us at support@toofreshtowaste.com.',
        'Reset my password: https://toofreshtowaste.com/en/forgot-password',
        '',
        'Best regards,',
        'The Too Fresh To Waste Team',
      ].join('\n'),
    );
  });

  it('greets a nameless reader with the fallback name of their language', async () => {
    await build().sendMfaChangedEmail(userIn('fr', { firstName: '' }), 'enabled', CHANGED_AT, true);

    expect(sent().text?.split('\n')[0]).toBe(`Bonjour ${EMAIL_MESSAGES.fr.common.fallbackName},`);
  });

  /** A catalog line as a reader sees it: placeholders filled, no `**`. */
  const readable = (line: string, params: Record<string, string>): string =>
    Object.entries(params).reduce(
      (text, [key, value]) => text.replace(`{${key}}`, value),
      line.replace(/\*\*/g, ''),
    );
  /** The HTML's text with the markup taken out. */
  const visible = (html: string): string => prose(html).replace(/<[^>]*>/g, '');

  /**
   * The way back follows forgot-password's rule (socialSignInProvider): a
   * Google, Facebook or Apple account is never sent a reset link there, even
   * with a linked password, so its email must not promise one.
   */
  /**
   * Where the unknown devices are signed out depends on the role: a consumer
   * (or a driver) has only the app's Security screen; a merchant, a location
   * manager, an admin or a moderator also has the settings on the website.
   * Admins and moderators cannot use Google sign-in, but are told the same if
   * they get here. A role not stored reads as the schema default, consumer.
   */
  const NOTICE_BY_ROLE: ReadonlyArray<[string, UserRole | undefined, 'app' | 'website']> = [
    ['consumer', UserRole.CONSUMER, 'app'],
    ['driver', UserRole.DRIVER, 'app'],
    ['role not stored', undefined, 'app'],
    ['merchant', UserRole.MERCHANT, 'website'],
    ['location manager', UserRole.LOCATION_MANAGER, 'website'],
    ['admin', UserRole.ADMIN, 'website'],
    ['moderator', UserRole.MODERATOR, 'website'],
  ];

  const providerNoticeFor = (m: EmailMessages['mfaChanged'], place: 'app' | 'website') =>
    place === 'app' ? m.providerNotice : m.providerNoticeWebsite;

  describe.each<[string, string]>([
    ['google', 'Google'],
    ['facebook', 'Facebook'],
    ['apple', 'Apple'],
  ])('a %s account', (authProvider, label) => {
    it.each(EMAIL_LOCALES.flatMap(locale => NOTICE_BY_ROLE.map(row => [locale, ...row] as const)))(
      '%s, %s: secure the provider account and write to support; no reset link, no reset button',
      async (locale, _role, role, place) => {
        for (const change of MFA_CHANGES) {
          post.mockClear();
          await build().sendMfaChangedEmail(
            userIn(locale, { authProvider, ...(role === undefined ? {} : { role }) }),
            change,
            CHANGED_AT,
            mfaChangeSignsOut(change),
          );
          const m = EMAIL_MESSAGES[locale].mfaChanged;
          const { html, text = '' } = sent();
          const notice = readable(providerNoticeFor(m, place), {
            provider: label,
            email: SUPPORT_EMAIL,
          });
          const other = readable(providerNoticeFor(m, place === 'app' ? 'website' : 'app'), {
            provider: label,
            email: SUPPORT_EMAIL,
          });

          for (const body of [visible(html), text]) {
            expect(body).toContain(notice);
            expect(body).not.toContain(other);
            expect(body).toContain(label);
            expect(body).not.toContain('/forgot-password');
            expect(body).not.toContain(m.button);
            expect(body).not.toContain(readable(m.notice, { email: SUPPORT_EMAIL }));
            expect(body).not.toMatch(/\{\w+\}/);
          }
          expect(html).not.toContain('forgot-password');
        }
      },
    );
  });

  it.each<[string, UserRole, string]>([
    [
      'a consumer',
      UserRole.CONSUMER,
      'Was this not you? Secure your Google account now: change its password and check the devices signed in to it. That signs no one out here: sign out the devices you do not recognise on the Security screen in our app, or contact us at support@toofreshtowaste.com and we will.',
    ],
    [
      'a merchant',
      UserRole.MERCHANT,
      'Was this not you? Secure your Google account now: change its password and check the devices signed in to it. That signs no one out here: sign out the devices you do not recognise on the Security screen in our app or in your settings on our website, or contact us at support@toofreshtowaste.com and we will.',
    ],
  ])(
    'keeps the English plain text for %s with Google exactly, line by line',
    async (_label, role, wayBack) => {
      await build().sendMfaChangedEmail(
        userIn('en', { authProvider: 'google', role }),
        'enabled',
        CHANGED_AT,
        true,
      );

      expect(sent().text).toBe(
        [
          'Hi Amira,',
          '',
          'Two-step verification was turned on for your account. From now on, signing in asks for a code from your authenticator app or one of your backup codes.',
          `This happened on ${formatEmailDateTime(CHANGED_AT, 'en')} (Tunis time).`,
          'For your security, every other device signed in to your account was signed out.',
          '',
          wayBack,
          '',
          'Best regards,',
          'The Too Fresh To Waste Team',
        ].join('\n'),
      );
    },
  );

  /**
   * Securing the provider signs no one out here, so the notice names where a
   * device can be signed out: the app's Security screen, by the title the app
   * itself shows in that language, and, for an account with a web dashboard
   * only, the settings on the website. A consumer has no such page, so its
   * notice never mentions one. Support stays the fallback.
   */
  it.each<[EmailLocale, RegExp]>([
    ['en', /website/],
    ['fr', /site/],
    ['ar', /موقع/],
  ])(
    "%s: each provider notice names the app's Security screen; only the dashboard one names the website",
    (locale, website) => {
      const m = EMAIL_MESSAGES[locale].mfaChanged;
      const appTitle = mobileMessages(locale).navigation.security;

      for (const notice of [m.providerNotice, m.providerNoticeWebsite]) {
        expect(notice).toContain(appTitle);
        expect(notice).toContain('{email}');
        expect(notice).toContain('{provider}');
        expect(notice).not.toMatch(/Sessions|الجلسات/);
      }
      expect(m.providerNotice).not.toMatch(website);
      expect(m.providerNoticeWebsite).toMatch(website);
    },
  );

  /** An Arabic reader's account as stored before authProvider existed. */
  const { authProvider: _none, ...storedBeforeProvider } = userIn('ar');

  /** Arabic, each sign-in shape against the path forgot-password gives it. */
  it.each<[string, User, 'reset' | string]>([
    [
      'a local account with a password',
      userIn('ar', { authProvider: 'local', password: '$argon2id$hash' }),
      'reset',
    ],
    ['a local account without one', userIn('ar', { authProvider: 'local' }), 'reset'],
    [
      'a Google account that linked a password',
      userIn('ar', { authProvider: 'google', password: '$argon2id$hash' }),
      'Google',
    ],
    ['a Google account without one', userIn('ar', { authProvider: 'google' }), 'Google'],
    // A missing authProvider is local (the schema default), as forgot-password reads it.
    // User types authProvider as always present; this row is the stored shape that lacks it.
    ['an account stored before authProvider', storedBeforeProvider as User, 'reset'],
    ['an empty authProvider', userIn('ar', { authProvider: '' as User['authProvider'] }), 'reset'],
  ])('%s, in Arabic: the path forgot-password gives it', async (_label, account, wayBack) => {
    await build().sendMfaChangedEmail(account, 'disabled', CHANGED_AT, true);
    const m = EMAIL_MESSAGES.ar.mfaChanged;
    const { html, text = '' } = sent();
    const reset = readable(m.notice, { email: SUPPORT_EMAIL });

    expect(html.includes('href="https://toofreshtowaste.com/ar/forgot-password"')).toBe(
      wayBack === 'reset',
    );
    for (const body of [visible(html), text]) {
      if (wayBack === 'reset') {
        expect(body).toContain(reset);
        expect(body).toContain(m.button);
        expect(body).toContain('https://toofreshtowaste.com/ar/forgot-password');
        expect(body).not.toContain('Google');
      } else {
        expect(body).toContain(
          readable(m.providerNotice, { provider: wayBack, email: SUPPORT_EMAIL }),
        );
        expect(body).not.toContain(reset);
        expect(body).not.toContain(m.button);
        expect(body).not.toContain('forgot-password');
      }
    }
  });
});
