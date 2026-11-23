/**
 * The `/m/[slug]` route around the page body: a hidden or unknown store is a
 * real 404 (from the metadata and the page alike, before anything streams), a
 * failed API call reaches the error boundary instead of an empty page, the
 * metadata names the store in all three locales, and the page is cached.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { PUBLIC_STORE_CACHE_SECONDS } from '@foodwaste/shared';

import { fetchPublicMerchant } from '@/lib/public-api';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { newStoreFixture, storePageFixture } from '@/test-support/public-merchant-fixtures';

import * as Sentry from '@sentry/nextjs';
import { setRequestLocale } from 'next-intl/server';

import StorePageError from '../error';
import StoreLayout from '../layout';
import * as storeRouteModule from '../page';
import StoreRoute, { generateMetadata } from '../page';

import type { ComponentProps } from 'react';

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
}));
jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const all = {
    en: jest.requireActual<object>('@/messages/en.json'),
    fr: jest.requireActual<object>('@/messages/fr.json'),
    ar: jest.requireActual<object>('@/messages/ar.json'),
  };
  return {
    setRequestLocale: jest.fn(),
    getTranslations: async ({
      locale,
      namespace,
    }: {
      locale: 'en' | 'fr' | 'ar';
      namespace: string;
    }) =>
      Promise.resolve(
        intl.createTranslator({ locale, messages: all[locale], namespace: namespace as never }),
      ),
  };
});
jest.mock('@/lib/public-api', () => ({ fetchPublicMerchant: jest.fn() }));
jest.mock('@/components/layout', () => ({ Header: () => <header data-testid='site-header' /> }));
jest.mock('../_components/StorePage', () => ({
  StorePage: async ({ store }: { store: { name: string } }) =>
    Promise.resolve(<main data-testid='store-body'>{store.name}</main>),
}));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const fetchStore = jest.mocked(fetchPublicMerchant);
const params = (slug: string, locale = 'en') => ({ params: Promise.resolve({ locale, slug }) });

beforeEach(() => fetchStore.mockReset());

describe('a store the API does not serve', () => {
  it('is a 404 from the page', async () => {
    fetchStore.mockResolvedValue(null);
    await expect(StoreRoute(params('closed-shop'))).rejects.toThrow(NOT_FOUND);
  });

  it('is a 404 from the metadata too, which runs first', async () => {
    fetchStore.mockResolvedValue(null);
    await expect(generateMetadata(params('closed-shop'))).rejects.toThrow(NOT_FOUND);
  });
});

describe('a failed request', () => {
  it('is thrown to the error boundary, never rendered as an empty page or a 404', async () => {
    fetchStore.mockRejectedValue(new Error('Public store request failed (503)'));
    await expect(StoreRoute(params('chez-ali'))).rejects.toThrow('503');
  });

  it.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ] as const)(
    '%s: the error page offers a retry that fetches again, and a way home',
    (locale, messages) => {
      const retry = jest.fn();
      render(
        <NextIntlClientProvider
          locale={locale}
          messages={{ storePageError: messages.storePageError }}
        >
          <StorePageError error={new Error('boom')} retry={retry} />
        </NextIntlClientProvider>,
      );

      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
        messages.storePageError.title,
      );
      expect(screen.queryByText('boom')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: messages.storePageError.retry }));
      expect(retry).toHaveBeenCalledTimes(1);
      // The failure reaches monitoring, not only the visitor.
      expect(Sentry.captureException).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'boom' }),
      );
      expect(screen.getByRole('link', { name: messages.storePageError.home })).toHaveAttribute(
        'href',
        '/',
      );
    },
  );
});

describe('a store the API serves', () => {
  it('renders the header and the store', async () => {
    fetchStore.mockResolvedValue(storePageFixture());
    render(await StoreRoute(params('boulangerie-el-menzah-ariana')));
    expect(screen.getByTestId('site-header')).toBeInTheDocument();
    expect(screen.getByTestId('store-body')).toHaveTextContent('Boulangerie El Menzah');
  });

  it.each(['en', 'fr', 'ar'] as const)(
    '%s: metadata names the store, at its own address, in all three languages',
    async locale => {
      const store = storePageFixture();
      fetchStore.mockResolvedValue(store);
      const meta = await generateMetadata(params(store.slug, locale));

      const title =
        typeof meta.title === 'object' && meta.title && 'absolute' in meta.title
          ? meta.title.absolute
          : meta.title;
      expect(String(title)).toContain(store.name);
      expect(meta.description).toContain(store.name);
      expect(meta.description).toContain(
        new Intl.NumberFormat(locale).format(store.impact.mealsRecovered),
      );
      expect(String(meta.alternates?.canonical)).toContain(`/${locale}/m/${store.slug}`);
      expect(Object.keys(meta.alternates?.languages ?? {})).toHaveLength(4);
      expect(meta.robots).not.toEqual(expect.objectContaining({ index: false }));
    },
  );

  it('one meal reads as one meal, in every language', async () => {
    const store = storePageFixture({ impact: { ...storePageFixture().impact, mealsRecovered: 1 } });
    fetchStore.mockResolvedValue(store);
    expect((await generateMetadata(params(store.slug, 'en'))).description).toContain(
      'became about 1 meal.',
    );
    expect((await generateMetadata(params(store.slug, 'ar'))).description).toContain('وجبة واحدة');
  });

  it('sales too small to round to a meal get the welcome description, not "0 meals"', async () => {
    const store = storePageFixture({ impact: { ...storePageFixture().impact, mealsRecovered: 0 } });
    fetchStore.mockResolvedValue(store);
    const meta = await generateMetadata(params(store.slug));
    expect(meta.description).not.toMatch(/0 meals?/);
  });

  it('a store with nothing sold yet gets the welcome description, not "0 meals"', async () => {
    const store = newStoreFixture();
    fetchStore.mockResolvedValue(store);
    const meta = await generateMetadata(params(store.slug));
    expect(meta.description).toBe(en.storePage.meta.descriptionNew.replace('{name}', store.name));
  });
});

describe('the segment layout', () => {
  it('sets the request locale, so reading messages there keeps the page static', async () => {
    jest.mocked(setRequestLocale).mockClear();
    await StoreLayout({ children: null, params: Promise.resolve({ locale: 'ar' }) });
    expect(setRequestLocale).toHaveBeenCalledWith('ar');
  });
});

describe('caching', () => {
  // These hold the configuration only. Whether a store really renders and then
  // comes from the cache, and whether its 404 keeps the visitor's language, is
  // tests/visual/store-page.spec.ts on the production build.
  it('is cached for as long as the API caches the store', () => {
    expect(storeRouteModule.revalidate).toBe(PUBLIC_STORE_CACHE_SECONDS);
  });

  it('renders each store on its first visit, none at build, and is never forced static', () => {
    expect(storeRouteModule.generateStaticParams()).toEqual([]);
    expect(storeRouteModule).not.toHaveProperty('dynamic');
  });
});
