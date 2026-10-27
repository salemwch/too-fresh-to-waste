/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import CompaniesPage from '../page';

jest.mock('@/components/layout', () => ({ Header: () => null }));

/**
 * The HTML the server sends is what the browser paints first, before any
 * JavaScript. /companies had LCP 6.2 s (Lighthouse mobile, 2026-10-27) because
 * its hero copy left the server as framer-motion `style="opacity:0"` and only
 * appeared after hydration. Anything in the hero hidden that way, or by a
 * scroll-reveal class (which only JavaScript undoes), fails here.
 */
function heroHtml(): string {
  const html = renderToString(
    <NextIntlClientProvider locale='en' messages={en}>
      <CompaniesPage />
    </NextIntlClientProvider>,
  );
  const start = html.indexOf('<section');
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

describe('/companies server HTML', () => {
  it('carries the hero headline and the paragraph under it', () => {
    const hero = heroHtml();

    expect(hero).toContain('<h1');
    expect(hero).toContain(en.companies.hero.sub);
  });

  it('hides nothing in the hero behind an inline zero opacity', () => {
    expect(heroHtml()).not.toMatch(/opacity:\s*0(?![.\d])/);
  });

  it('puts nothing in the hero behind the scroll reveal', () => {
    expect(heroHtml().match(/class="[^"]*\bsr-[a-z0-9]+[^"]*"/g) ?? []).toEqual([]);
  });
});
