/**
 * @jest-environment node
 *
 * What the locale layout may default for every page below it.
 *
 * It used to default a canonical and hreflang pointing at the homepage, and
 * "index, follow". Every page without metadata of its own inherited them, and
 * so did every 404: an unknown URL answered with a canonical to the homepage
 * and "index, follow" beside Next.js's "noindex" (2026-10-15). A canonical to
 * the homepage on any other page tells search engines that page is a duplicate
 * of the homepage. Those belong to each page (buildPageMetadata); the layout
 * keeps only what is true of every page.
 */
import { generateMetadata } from '@/app/[locale]/layout';

const params = (locale: string) => ({ params: Promise.resolve({ locale }) });

describe.each(['en', 'fr', 'ar'])('locale layout metadata (%s)', locale => {
  it('sets no canonical and no language alternates for the pages below it', async () => {
    const metadata = await generateMetadata(params(locale));

    expect(metadata.alternates).toBeUndefined();
  });

  it('names no page in Open Graph: each page gives its own og:url', async () => {
    const metadata = await generateMetadata(params(locale));
    const og = metadata.openGraph as Record<string, unknown> | undefined;

    expect(og?.['url']).toBeUndefined();
    // What is true of every page stays: the site name and the share image.
    expect(og?.['siteName']).toBeTruthy();
  });

  it('states no index or follow, and keeps the preview sizes', async () => {
    const metadata = await generateMetadata(params(locale));
    const robots = metadata.robots as Record<string, unknown> | undefined;
    const googleBot = robots?.['googleBot'] as Record<string, unknown> | undefined;

    expect(robots?.['index']).toBeUndefined();
    expect(robots?.['follow']).toBeUndefined();
    expect(googleBot?.['index']).toBeUndefined();
    expect(googleBot?.['max-image-preview']).toBe('large');
  });
});
