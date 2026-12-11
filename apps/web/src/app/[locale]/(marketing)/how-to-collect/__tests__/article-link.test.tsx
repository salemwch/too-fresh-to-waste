/**
 * The walkthrough article link at the foot of /how-to-collect opens that
 * article in the reader's own language.
 *
 * Blog slugs are per locale (src/content/blog/<locale>/), so the English slug
 * the page used to hardcode answered 404 on /fr and /ar. The page is rendered
 * for real from the locale files and the posts on disk; each link must name a
 * post that exists in its locale, and be the how-to-collect article.
 */
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { getPostBySlug } from '@/lib/blog';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import HowToCollectPage from '../page';

import type { ComponentProps } from 'react';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const all = {
    en: jest.requireActual<object>('@/messages/en.json'),
    fr: jest.requireActual<object>('@/messages/fr.json'),
    ar: jest.requireActual<object>('@/messages/ar.json'),
  };
  return {
    setRequestLocale: () => undefined,
    getTranslations: async ({ locale, namespace }: { locale: Locale; namespace: string }) =>
      Promise.resolve(
        intl.createTranslator({ locale, messages: all[locale], namespace: namespace as never }),
      ),
  };
});
jest.mock('@/components/layout', () => ({ Header: () => null }));
// An async server component jsdom cannot render; the provider below supplies the messages.
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

describe.each(['en', 'fr', 'ar'] as const)('/%s/how-to-collect', locale => {
  it('links to the how-to-collect article written in that language', async () => {
    const page = await HowToCollectPage({ params: Promise.resolve({ locale }) });
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        {page}
      </NextIntlClientProvider>,
    );

    const href = screen
      .getByRole('link', { name: MESSAGES[locale].howToCollect.cta.article })
      .getAttribute('href');
    const slug = href?.match(/^\/blog\/(.+)$/)?.[1];

    expect(slug).toBeDefined();
    const post = getPostBySlug(slug as string, locale);
    expect(post).not.toBeNull();
    expect(post?.locale).toBe(locale);
    expect(post?.translationKey).toBe('how-to-collect');
  });
});
