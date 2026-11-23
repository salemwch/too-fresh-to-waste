/**
 * Everything that has to be registered somewhere else for /heroes to work in
 * production, each checked through the thing that resolves it rather than by
 * reading source:
 *
 * - the (marketing) layout really sends the page's message namespace;
 * - the sitemap advertises the page in every locale;
 * - the page's metadata points canonical and hreflang at /heroes;
 * - every locale keeps the headline's <accent> tag;
 * - the client fetch hits the backend route and unwraps the envelope.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import fr from '../../../../../messages/fr.json';
import { staticSitemapEntries } from '@/lib/sitemap-entries';
import { usePublicHeroes } from '@/hooks/use-public';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';
import { apiClient } from '@/lib/api-client';
import { pickMessages } from '@/lib/pick-messages';
import type { PublicHeroWall } from '@/types/public';

import HeroesWallClient from '../_components/HeroesWallClient';
import { generateMetadata } from '../page';

import type { ReactNode } from 'react';

jest.mock('@/lib/api-client', () => ({ apiClient: { get: jest.fn() } }));

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

const WALL: PublicHeroWall = {
  heroes: [
    {
      rank: 1,
      displayName: 'Yassine B.',
      photoUrl: null,
      city: 'Sousse',
      bagsSaved: 48,
      carbonAvoidedKg: 192,
      heroSince: '2026-07-02',
    },
  ],
  total: 1,
};

const getMock = apiClient.get as jest.Mock;

const withQueryClient = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => {
  getMock.mockReset();
});

describe('the client fetch', () => {
  it('GETs /heroes and hands back the wall, not the response envelope', async () => {
    getMock.mockResolvedValue({ data: { status: 200, message: 'ok', data: WALL } });
    const { result } = renderHook(() => usePublicHeroes(), { wrapper: withQueryClient });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getMock).toHaveBeenCalledWith('/heroes');
    expect(result.current.data).toEqual(WALL);
  });
});

describe.each(LOCALES)('/heroes registration (%s)', (locale, messages) => {
  it('is sent its messages by its route provider, so no key renders raw', () => {
    expect(MARKETING_ROUTE_NAMESPACES['/heroes']).toContain('heroesWall');

    getMock.mockReturnValue(new Promise(() => undefined));
    const { container } = render(
      withQueryClient({
        children: (
          <NextIntlClientProvider
            locale={locale}
            // Safe: these are the same message files the layout's getMessages()
            // returns. Their inferred JSON type (it includes string arrays) does
            // not match next-intl's declared shape, so it goes through unknown.
            messages={pickMessages(
              messages as unknown as AbstractIntlMessages,
              MARKETING_ROUTE_NAMESPACES['/heroes'],
            )}
            timeZone='Africa/Tunis'
            onError={() => undefined}
          >
            <HeroesWallClient />
          </NextIntlClientProvider>
        ),
      }),
    );
    expect(container.textContent).not.toMatch(/heroesWall\./);
  });

  it('keeps exactly one <accent> phrase in the headline', () => {
    const title = (messages as typeof en).heroesWall.hero.title;
    expect(title.match(/<accent>[^<]+<\/accent>/g)).toHaveLength(1);
  });

  it('is in the sitemap', () => {
    const urls = staticSitemapEntries().map(entry => entry.url);
    expect(urls.some(url => url.endsWith(`/${locale}/heroes`))).toBe(true);
  });

  it('points canonical and every hreflang alternate at /heroes', async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ locale }) });
    const canonical = String(metadata.alternates?.canonical ?? '');
    expect(canonical).toMatch(new RegExp(`/${locale}/heroes$`));

    const languages = Object.values(metadata.alternates?.languages ?? {}).map(String);
    expect(languages.length).toBeGreaterThanOrEqual(3);
    languages.forEach(url => expect(url).toMatch(/\/heroes$/));
    expect(metadata.title).toBeTruthy();
    expect(String(metadata.description ?? '').length).toBeLessThanOrEqual(
      locale === 'ar' ? 400 : 160,
    );
  });
});
