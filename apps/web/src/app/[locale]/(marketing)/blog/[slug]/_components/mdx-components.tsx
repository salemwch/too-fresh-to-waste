import { HighlighterMark } from '@/components/handdrawn';

import type { ReactNode } from 'react';

/**
 * How the blog renders MDX: one element map for every post. Its own module so
 * a test can compile real posts with exactly what the page uses; a page file
 * may not export anything Next.js does not expect.
 */
export const mdxComponents = {
  // children is destructured rather than left in the spread so the element
  // visibly has content: MDX always supplies it, but a lone {...props} hides
  // that from static analysis and reads as an empty heading.
  h2: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2
      className='font-heading text-3xl font-light mt-3xl mb-xl text-brand-deep leading-snug'
      {...props}
    >
      {children}
    </h2>
  ),
  h3: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h3 className='text-lg font-semibold mt-4xl mb-md text-brand-deep' {...props}>
      {children}
    </h3>
  ),
  p: (props: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p className='text-[15px] leading-[1.85] text-brand-deep/80 mb-xl' {...props} />
  ),
  a: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      className='text-brand-green underline underline-offset-2 hover:text-brand-deep transition-colors'
      target={props.href?.startsWith('http') ? '_blank' : undefined}
      rel={props.href?.startsWith('http') ? 'noopener noreferrer' : undefined}
      {...props}
    >
      {children}
    </a>
  ),
  ul: (props: React.HTMLAttributes<HTMLUListElement>) => (
    <ul
      className='space-y-sm my-xl ps-xl list-disc marker:text-brand-green text-[15px] text-brand-deep/80'
      {...props}
    />
  ),
  ol: (props: React.HTMLAttributes<HTMLOListElement>) => (
    <ol
      className='space-y-sm my-xl ps-xl list-decimal marker:text-brand-green text-[15px] text-brand-deep/80'
      {...props}
    />
  ),
  li: (props: React.HTMLAttributes<HTMLLIElement>) => <li className='leading-relaxed' {...props} />,
  strong: (props: React.HTMLAttributes<HTMLElement>) => (
    <strong className='font-semibold text-brand-deep' {...props} />
  ),
  em: (props: React.HTMLAttributes<HTMLElement>) => (
    <em className='italic text-brand-deep/70' {...props} />
  ),
  blockquote: (props: React.HTMLAttributes<HTMLQuoteElement>) => (
    <blockquote
      className='border-s-2 border-brand-coral ps-xl my-2xl text-brand-deep/65 italic text-[15px] leading-relaxed'
      {...props}
    />
  ),
  hr: () => <hr className='border-brand-deep/10 my-6xl' />,
  img: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    <span className='block my-4xl text-center'>
      <img
        {...props}
        alt={props.alt ?? ''}
        className='inline-block max-h-[520px] w-auto rounded-2xl shadow-xl'
      />
      {props.alt && (
        <span className='block mt-sm text-[11px] uppercase tracking-wider text-brand-deep/35'>
          {props.alt}
        </span>
      )}
    </span>
  ),
  table: (props: React.HTMLAttributes<HTMLTableElement>) => (
    <div className='overflow-x-auto my-2xl'>
      <table className='w-full text-sm border-collapse' {...props} />
    </div>
  ),
  th: (props: React.HTMLAttributes<HTMLTableCellElement>) => (
    <th
      className='text-start px-lg py-sm bg-brand-deep text-brand-cream text-xs uppercase tracking-wider font-medium'
      {...props}
    />
  ),
  td: (props: React.HTMLAttributes<HTMLTableCellElement>) => (
    <td className='px-lg py-sm border-b border-brand-deep/10 text-brand-deep/75' {...props} />
  ),
  /**
   * The one figure a post hangs on, marked as a reader would mark a printout
   * (DESIGN.md §19-E37): the page's one highlighter, so at most once a post.
   * `mdx-components.test.tsx` compiles every post with this map to hold that.
   */
  KeyFigure: ({ children }: { children?: ReactNode }) => (
    <HighlighterMark>{children}</HighlighterMark>
  ),
};
