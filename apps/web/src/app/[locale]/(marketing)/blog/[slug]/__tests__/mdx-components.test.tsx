/**
 * The blog's key-figure mark (DESIGN.md §19-E37): what each post marks, and
 * what the page renders the mark as.
 *
 * Compiling the posts here is not possible: the MDX toolchain is ESM-only and
 * this Jest setup does not transform it. A post that used a component the map
 * lacks still fails, because `next build` prerenders every post and MDX throws
 * "Expected component KeyFigure to be defined". What the build cannot see is a
 * post marking two figures, which would put two highlighters on a page that is
 * allowed one, or the mark rendering as something else. Those are held here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { render } from '@testing-library/react';

import { mdxComponents } from '../_components/mdx-components';

const BLOG = join(process.cwd(), 'src/content/blog');

const POSTS = ['en', 'fr', 'ar'].flatMap(locale =>
  readdirSync(join(BLOG, locale))
    .filter(file => file.endsWith('.mdx'))
    .map(file => {
      const source = readFileSync(join(BLOG, locale, file), 'utf8');
      const key = /translationKey:\s*'([^']+)'/.exec(source)?.[1] ?? '';
      return [`${locale}/${file}`, key, source] as const;
    }),
);

/** Posts that hang on one figure. A how-to (`how-to-collect`) has none. */
const KEYED = new Set([
  'real-cost-tunisia',
  'bakeries-reduce-waste',
  'bakery-surplus-options',
  'save-money-tunis',
  'what-is-surprise-bag',
]);

/** The marked figures in a post's body, the frontmatter excluded. */
const figuresIn = (source: string): string[] => {
  const body = source.split(/^---$/m).slice(2).join('---');
  return Array.from(body.matchAll(/<KeyFigure>([^<]*)<\/KeyFigure>/g), m => m[1] ?? '');
};

it('found posts in every locale, so this suite is not vacuous', () => {
  expect(POSTS.length).toBeGreaterThanOrEqual(15);
  POSTS.forEach(([, key]) => expect(key).not.toBe(''));
});

describe.each(POSTS)('%s', (_file, key, source) => {
  it('marks exactly its one key figure, and a number at that', () => {
    const figures = figuresIn(source);

    expect(figures).toHaveLength(KEYED.has(key) ? 1 : 0);
    figures.forEach(figure => expect(figure).toMatch(/\d/));
  });
});

it('renders a key figure as the page’s one highlighter, words kept as text', () => {
  const { container } = render(<>{mdxComponents.KeyFigure({ children: '10 à 20 %' })}</>);
  const word = container.querySelector('.hd-word');

  expect(word?.textContent).toBe('10 à 20 %');
  expect(container.querySelectorAll('[data-mark="highlight"]')).toHaveLength(1);
  expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
});

describe('post images', () => {
  const renderImage = (alt?: string) =>
    render(<>{mdxComponents.img({ src: '/images/buy-screen-onoarding/home-screen.webp', alt })}</>);

  it('reserves the screenshot’s space before it loads, so the text under it does not jump', () => {
    const { container } = renderImage('Browse offers near you');
    const img = container.querySelector('img');

    // Every post image is an app screenshot, 560 x 1100.
    expect(img).toHaveAttribute('width', '560');
    expect(img).toHaveAttribute('height', '1100');
    expect(img).toHaveAttribute('loading', 'lazy');
  });

  it('keeps the image’s own shape, capped in height, instead of a fixed 520px box (class level: no layout in jsdom)', () => {
    const img = renderImage('Browse offers near you').container.querySelector('img')!;

    // A fixed height made a landscape or failed image a mostly empty 520px
    // box. With `h-auto` the width/height attributes set the ratio, the file's
    // own ratio once it loads, and the cap only stops a tall one.
    expect(img).toHaveClass('h-auto', 'w-auto', 'max-w-full', 'max-h-[520px]');
    expect(img.className).not.toMatch(/(^|\s)h-\[\d+px\]/);
  });

  it('reserves the size the post gives, when it gives both', () => {
    const { container } = render(
      <>
        {mdxComponents.img({ src: '/images/blog/chart.webp', alt: '', width: 1600, height: 900 })}
      </>,
    );
    const img = container.querySelector('img');

    expect(img).toHaveAttribute('width', '1600');
    expect(img).toHaveAttribute('height', '900');
  });

  it('falls back to the screenshot size as a pair, never one given side with the other default', () => {
    const { container } = render(
      <>{mdxComponents.img({ src: '/images/blog/chart.webp', alt: '', width: 1600 })}</>,
    );
    const img = container.querySelector('img');

    // 1600 x 1100 would be neither the image's shape nor the screenshot's.
    expect(img).toHaveAttribute('width', '560');
    expect(img).toHaveAttribute('height', '1100');
  });

  it('captions with its alt text at a readable size and colour, or not at all', () => {
    const { getByText } = renderImage('Browse offers near you');
    const caption = getByText('Browse offers near you');

    expect(caption).toHaveClass('text-sm', 'text-brand-deep/75');
    expect(caption.className).not.toMatch(/text-\[11px\]|\/35/);

    const bare = renderImage(undefined).container;
    expect(bare.querySelector('img')).toHaveAttribute('alt', '');
    expect(bare.querySelectorAll('span span')).toHaveLength(0);
  });
});

it('rules a quotation in the light-ground accent, never coral (§2.2)', () => {
  const { container } = render(<>{mdxComponents.blockquote({ children: 'Quoted.' })}</>);
  const quote = container.querySelector('blockquote');

  expect(quote).toHaveClass('border-brand-green');
  expect(quote?.className).not.toMatch(/coral/);
});
