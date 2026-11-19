/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import BlogPage from '@/app/[locale]/(marketing)/blog/page';
import BlogPostPage from '@/app/[locale]/(marketing)/blog/[slug]/page';
import ConsumerPage from '@/app/[locale]/(marketing)/consumer/page';
import FoodWasteFactsPage from '@/app/[locale]/(marketing)/food-waste-facts/page';
import ReferralPage from '@/app/[locale]/(referral)/r/[code]/page';
import { SignupHero } from '@/components/merchant-signup/signup-hero';
import { getAllPosts } from '@/lib/blog';

import type { ComponentProps, ReactElement, ReactNode } from 'react';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const messages = jest.requireActual<typeof import('@/messages/en.json')>('@/messages/en.json');
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (opts?: string | { namespace?: string }) => {
      const namespace = typeof opts === 'string' ? opts : opts?.namespace;
      const t = intl.createTranslator({
        locale: 'en',
        messages,
        ...(namespace ? { namespace: namespace as never } : {}),
      });
      return Promise.resolve(t);
    },
  };
});
// The header has its own logo images; only each page's first image is under test.
jest.mock('@/components/layout', () => ({ Header: () => null }));
// An async server component renderToString cannot render; the provider below
// supplies the messages instead.
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
// The post body: the MDX toolchain is ESM-only and not transformed here (as in
// title-length.test.ts). The cover image sits above it, in the page itself.
jest.mock('next-mdx-remote/rsc', () => ({ MDXRemote: () => null }));
jest.mock('remark-gfm', () => () => undefined);

/**
 * The first image of each page, as the server sends it. Next 16 deprecated
 * `priority`, and these moved to `preload` (the LCP image) or `loading="eager"`
 * (the referral logo) on 2026-11-14. Either way the browser must find the
 * image in the HTML head, before layout: the loss to catch is an image that
 * quietly became lazy.
 *
 * What produces the hint, read in the installed versions (Next 16.4.1, React
 * 19.2.3):
 * - next/image leaves `loading` off the `<img>` for `preload` and lazy-loads
 *   only when neither `preload`, `priority` nor a `loading` is given
 *   (`get-img-props.js`, `isLazy`).
 * - React's server renderer preloads every `<img>` that is not lazy, the first
 *   ten at high priority (react-dom-server, `case "img"`), as one
 *   `<link rel="preload" as="image" imageSrcSet imageSizes>`.
 * - `preload` also calls `ReactDOM.preload` with the same srcset and sizes;
 *   React keys image preloads on those, so it is the same single link.
 * So `preload` and `loading="eager"` send the same link, and dropping both
 * sends `loading="lazy"` and no link. Checked on the HTML, not the props.
 */

const params = { params: Promise.resolve({ locale: 'en' }) };

const [featured] = getAllPosts('en');
const featuredCover = featured?.coverImage ?? '';
const featuredTitle = featured?.title ?? '';

interface FirstImage {
  name: string;
  page: () => Promise<ReactElement> | ReactElement;
  /** The `src` the page passes to <Image>. */
  src: string;
  /** Its `alt`, to tell it from another image with the same `src`. */
  alt: string;
}

const FIRST_IMAGES: FirstImage[] = [
  {
    name: 'blog index, featured cover (preload)',
    page: () => BlogPage(params),
    src: featuredCover,
    alt: featuredTitle,
  },
  {
    name: 'blog post, cover (preload)',
    page: () =>
      BlogPostPage({ params: Promise.resolve({ locale: 'en', slug: featured?.slug ?? '' }) }),
    src: featuredCover,
    alt: featuredTitle,
  },
  {
    name: 'consumer hero (preload)',
    page: () => ConsumerPage(params),
    src: '/images/pickup-today.webp',
    alt: en.consumer.hero.imageAlt,
  },
  {
    name: 'food-waste-facts hero (preload)',
    page: () => FoodWasteFactsPage(params),
    src: '/images/food-waste/hero-waste.jpg',
    alt: en.foodWasteFacts.hero.imageAlt,
  },
  {
    name: 'merchant sign-up hero background (preload)',
    page: () => <SignupHero />,
    src: '/images/hero-bg.jpg',
    alt: '',
  },
  {
    name: 'referral logo (loading="eager")',
    page: () => ReferralPage({ params: Promise.resolve({ locale: 'en', code: 'ABC123' }) }),
    src: '/images/green-header-center.png',
    alt: 'Too Fresh To Waste',
  },
];

async function serverHtml(image: FirstImage): Promise<string> {
  const page = await image.page();
  // Jest does not load next.config.js, whose `images.qualities` lists the 50
  // the sign-up hero asks for; next/image warns about the default list instead.
  const warn = console.warn.bind(console);
  const spy = jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes('images.qualities')) warn(...args);
  });
  try {
    return renderToString(
      <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
        {page}
      </NextIntlClientProvider>,
    );
  } finally {
    spy.mockRestore();
  }
}

const openingTags = (html: string, tag: 'img' | 'link'): string[] =>
  html.match(new RegExp(`<${tag}\\b[^>]*>`, 'gi')) ?? [];

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1]?.replace(/&amp;/g, '&');

/** The source image a URL loads: the optimiser's `url` parameter, or the URL itself. */
const sourceOf = (url: string): string =>
  url.startsWith('/_next/image?')
    ? (new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('url') ?? url)
    : url;

/** The `<link rel="preload" as="image">` for this source image, by href or srcset. */
const preloadLink = (html: string, src: string): string | undefined =>
  openingTags(html, 'link').find(tag => {
    if (attr(tag, 'rel') !== 'preload' || attr(tag, 'as') !== 'image') return false;
    const firstCandidate = (attr(tag, 'imageSrcSet') ?? '').trim().split(/\s+/)[0] ?? '';
    return sourceOf(attr(tag, 'href') ?? firstCandidate) === src;
  });

/** The `<img>` tags of this image: matched on its source and its alt. */
const imgTags = (html: string, image: FirstImage): string[] =>
  openingTags(html, 'img').filter(tag => {
    const src = attr(tag, 'src');
    return src !== undefined && sourceOf(src) === image.src && attr(tag, 'alt') === image.alt;
  });

it('found a featured blog post with a cover, so the blog rows test a real image', () => {
  expect(featuredCover).toMatch(/^\/images\//);
  expect(featuredTitle).not.toBe('');
});

describe.each(FIRST_IMAGES)('$name, server HTML', image => {
  let html = '';

  beforeAll(async () => {
    html = await serverHtml(image);
  });

  it('sends the image as one <img> that is not lazy-loaded', () => {
    const imgs = imgTags(html, image);

    expect(imgs).toHaveLength(1);
    expect(attr(imgs[0] ?? '', 'loading')).not.toBe('lazy');
  });

  it('asks for the image in a preload link, ahead of its <img>', () => {
    const link = preloadLink(html, image.src);
    const [img = ''] = imgTags(html, image);

    expect(link).toBeDefined();
    // renderToString has no <head>, so React puts the hint first; Next puts it in <head>.
    expect(html.indexOf(link ?? '')).toBeLessThan(html.indexOf(img));
  });
});
