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
