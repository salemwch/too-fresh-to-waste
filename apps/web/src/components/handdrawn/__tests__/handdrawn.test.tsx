/**
 * The hand-drawn primitives (DESIGN.md §13.14).
 *
 * What is asserted here is the contract each mark makes with the page: it is
 * decoration (out of the accessibility tree and the tab order), it leaves the
 * words it wraps as plain text, it draws in the token colour for its ground,
 * and it opts into exactly the play mode it was given. The CSS that turns
 * those classes into motion lives in globals.css and is exercised in a real
 * browser by tests/visual/handdrawn.spec.ts, which jsdom cannot do.
 */
import { render } from '@testing-library/react';

import {
  CircleMark,
  HandNote,
  HighlighterMark,
  InkGlobe,
  InkHeart,
  MarkerUnderline,
  SparkBurst,
} from '..';
import { PenArrow, type PenArrowVariant } from '../PenArrow';
import type { MarkPlay } from '../shared';

import type { ReactElement } from 'react';

const svgOf = (ui: ReactElement) => {
  const { container } = render(ui);
  const svg = container.querySelector('svg');
  if (!svg) throw new Error('no <svg> rendered');
  return { container, svg };
};

/** The word marks: each wraps text and hangs one SVG off it. */
const WORD_MARKS = [
  [
    'circle',
    (play: MarkPlay) => (
      <CircleMark tone='gold' play={play}>
        profit
      </CircleMark>
    ),
  ],
  [
    'underline',
    (play: MarkPlay) => (
      <MarkerUnderline tone='gold' play={play}>
        side
      </MarkerUnderline>
    ),
  ],
  ['highlight', (play: MarkPlay) => <HighlighterMark play={play}>surplus food</HighlighterMark>],
] as const;

describe.each(WORD_MARKS)('%s mark', (mark, build) => {
  it('is decoration: hidden from assistive tech and never focusable', () => {
    const { svg } = svgOf(build('static'));

    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveAttribute('data-mark', mark);
  });

  it('leaves the marked words as the only text, so copy and screen readers get plain words', () => {
    const { container, svg } = svgOf(build('static'));
    const word = container.firstElementChild;

    expect(word).toHaveClass('hd-word');
    expect(svg.textContent).toBe('');
    expect(word?.textContent).toBe(container.textContent);
    expect(container.textContent?.length).toBeGreaterThan(0);
  });

  it('is anchored to the word, not to the section', () => {
    const { container, svg } = svgOf(build('static'));

    // The svg is a direct child of the word's own box, which is what the
    // em-based insets in globals.css resolve against.
    expect(svg.parentElement).toBe(container.firstElementChild);
    expect(svg).toHaveClass('hd-svg', `hd-svg--${mark}`);
  });

  it('mirrors in RTL, so the stroke starts where an Arabic hand starts', () => {
    expect(svgOf(build('static')).svg).toHaveClass('rtl:-scale-x-100');
  });
});

describe('play modes', () => {
  const CASES = [
    ['load', 'hd-play-load', 'hd-play-reveal'],
    ['reveal', 'hd-play-reveal', 'hd-play-load'],
  ] as const;

  it.each(CASES)('%s opts into its own trigger and not the other', (play, own, other) => {
    for (const [, build] of WORD_MARKS) {
      const { svg } = svgOf(build(play));
      expect(svg).toHaveClass(own);
      expect(svg).not.toHaveClass(other);
    }
  });

  it('static (the default) carries no trigger, so nothing ever hides or animates it', () => {
    for (const [, build] of WORD_MARKS) {
      const { svg } = svgOf(build('static'));
      expect(svg).not.toHaveClass('hd-play-load');
      expect(svg).not.toHaveClass('hd-play-reveal');
    }
  });

  it('hands its delay and duration to the CSS as custom properties', () => {
    const { svg } = svgOf(
      <CircleMark tone='gold' play='load' delay={400} duration={750}>
        profit
      </CircleMark>,
    );

    expect(svg.style.getPropertyValue('--hd-delay')).toBe('400ms');
    expect(svg.style.getPropertyValue('--hd-duration')).toBe('750ms');
  });
});

describe('ink', () => {
  it('draws strokes on as fractions of their own length', () => {
    // pathLength="1" is what makes the dash units in hd-draw path-relative.
    // Without it, a long path would only draw its first pixel.
    const { svg } = svgOf(<CircleMark tone='gold'>x</CircleMark>);
    const paths = svg.querySelectorAll('path');

    expect(paths.length).toBeGreaterThan(0);
    paths.forEach(path => {
      expect(path).toHaveClass('hd-stroke');
      expect(path).toHaveAttribute('pathLength', '1');
      expect(path).toHaveAttribute('stroke', 'currentColor');
      expect(path).toHaveAttribute('fill', 'none');
    });
  });

  it.each([
    [
      'underline',
      <MarkerUnderline key='u' tone='green'>
        x
      </MarkerUnderline>,
    ],
    ['highlight', <HighlighterMark key='h'>x</HighlighterMark>],
  ])('sweeps the %s in as a filled shape, through a group the CSS can scale', (_name, ui) => {
    const { svg } = svgOf(ui);
    const group = svg.querySelector('g.hd-fill');

    expect(group).not.toBeNull();
    expect(group?.querySelector('path')).toHaveAttribute('fill', 'currentColor');
  });

  it.each([
    ['gold', 'text-secondary'],
    ['green', 'text-brand-green'],
    ['cream', 'text-brand-cream'],
  ] as const)('tone %s paints in %s', (tone, colourClass) => {
    expect(svgOf(<CircleMark tone={tone}>x</CircleMark>).svg).toHaveClass(colourClass);
    expect(svgOf(<MarkerUnderline tone={tone}>x</MarkerUnderline>).svg).toHaveClass(colourClass);
    expect(svgOf(<SparkBurst tone={tone} />).svg).toHaveClass(colourClass);
    expect(svgOf(<PenArrow tone={tone} variant='down' />).svg).toHaveClass(colourClass);
  });

  it('keeps the colour on the mark, never on the word it wraps', () => {
    const { container } = render(<CircleMark tone='gold'>profit</CircleMark>);

    expect(container.firstElementChild).not.toHaveClass('text-secondary');
  });

  it('sets the highlighted word in the one ink that passes on the pink', () => {
    // A heading's green italic emphasis is 3.08 on accent-300; primary-500 is
    // 6.41. The word takes primary-500 whatever its heading says.
    const { container } = render(<HighlighterMark>proof.</HighlighterMark>);

    expect(container.firstElementChild).toHaveClass('hd-word', 'text-primary-500');
  });

  it('paints the highlighter pink by default, and pink is never a stroke ink', () => {
    expect(svgOf(<HighlighterMark>x</HighlighterMark>).svg).toHaveClass('text-accent-300');

    // The pink is not a tone, so it cannot be put on a stroke (DESIGN.md §2.2).
    // @ts-expect-error - 'pink' is not a MarkTone
    render(<CircleMark tone='pink'>x</CircleMark>);
    // @ts-expect-error - the highlighter's tones are pink and gold, never a stroke ink
    render(<HighlighterMark tone='green'>x</HighlighterMark>);
  });

  it('keeps its tone even when a className asks for another colour', () => {
    // twMerge keeps the last colour class, and the tone is applied last, so a
    // caller cannot repaint a stroke pink through className (DESIGN.md §2.2).
    const spark = svgOf(<SparkBurst tone='green' className='text-accent-300' />).svg;
    const underline = svgOf(
      <MarkerUnderline tone='gold' inkClassName='text-accent-300'>
        x
      </MarkerUnderline>,
    ).svg;
    const { container } = render(
      <HandNote label='x' tone='green' arrow='down' className='text-accent-300' />,
    );

    expect(spark).toHaveClass('text-brand-green');
    expect(spark).not.toHaveClass('text-accent-300');
    expect(underline).toHaveClass('text-secondary');
    expect(underline).not.toHaveClass('text-accent-300');
    expect(container.querySelector('[data-mark="note"]')).not.toHaveClass('text-accent-300');
  });

  it("passes an enclosing link's hover state through to the underline", () => {
    const { svg } = svgOf(
      <MarkerUnderline tone='green' inkClassName='group-hover/heroes:opacity-70'>
        Heroes
      </MarkerUnderline>,
    );

    expect(svg).toHaveClass('group-hover/heroes:opacity-70');
  });
});

describe('SparkBurst', () => {
  it('is decoration that cannot catch a click or a selection', () => {
    const { svg } = svgOf(<SparkBurst tone='green' className='absolute size-12' />);

    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveClass('pointer-events-none', 'select-none', 'absolute', 'size-12');
  });

  it('does not mirror in RTL: the pair is placed by physical side', () => {
    expect(svgOf(<SparkBurst tone='green' />).svg).not.toHaveClass('rtl:-scale-x-100');
  });
});

describe('PenArrow', () => {
  const VARIANTS: PenArrowVariant[] = ['curve', 'down', 'back'];

  it.each(VARIANTS)('%s draws its shaft first and its two-armed head after', variant => {
    const { svg } = svgOf(<PenArrow variant={variant} />);
    const paths = Array.from(svg.querySelectorAll('path'));
    const heads = paths.filter(p => p.classList.contains('hd-head'));

    expect(paths).toHaveLength(3);
    expect(heads).toHaveLength(2);
    expect(paths[0]).not.toHaveClass('hd-head');
    paths.forEach(path => expect(path).toHaveAttribute('pathLength', '1'));
  });

  it.each(VARIANTS)('%s mirrors in RTL and is hidden from assistive tech', variant => {
    const { svg } = svgOf(<PenArrow variant={variant} />);

    expect(svg).toHaveClass('rtl:-scale-x-100');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('inherits the colour of the note it sits in when given no tone', () => {
    const { svg } = svgOf(<PenArrow variant='curve' />);

    expect(svg.getAttribute('class')).not.toMatch(/text-(secondary|brand-green)/);
  });
});

describe('HandNote', () => {
  it('keeps the note and its arrow out of the accessibility tree, and out of any link', () => {
    const { container } = render(<HandNote label='yes, all of it' tone='gold' arrow='back' />);
    const note = container.querySelector('[data-mark="note"]');

    expect(note).toHaveAttribute('aria-hidden', 'true');
    expect(note).toHaveClass('pointer-events-none', 'select-none');
    expect(note?.textContent).toBe('yes, all of it');
    expect(container.querySelector('a, button, [tabindex]')).toBeNull();
  });

  it('writes the note in the annotation face, in the tone colour', () => {
    const { container } = render(<HandNote label='écrivez-nous' tone='green' arrow='down' />);
    const note = container.querySelector('[data-mark="note"]');
    const text = note?.querySelector('.font-annotation');

    expect(note).toHaveClass('text-brand-green');
    expect(text?.textContent).toBe('écrivez-nous');
  });

  it.each([
    ['back', ['arrow', 'text']],
    ['curve', ['text', 'arrow']],
    ['down', ['text', 'arrow']],
  ] as const)('%s puts its parts in reading order %j', (arrow, order) => {
    const { container } = render(<HandNote label='note' tone='green' arrow={arrow} />);
    const parts = Array.from(container.querySelector('[data-mark="note"]')?.children ?? []).map(
      el => (el.getAttribute('data-mark') === 'arrow' ? 'arrow' : 'text'),
    );

    expect(parts).toEqual(order);
  });

  it('fades the note in, then starts the arrow after it, on the same trigger', () => {
    const { container } = render(
      <HandNote label='yes, all of it' tone='gold' arrow='back' play='load' delay={1200} />,
    );
    const text = container.querySelector('.font-annotation') as HTMLElement;
    const arrow = container.querySelector('[data-mark="arrow"]') as SVGElement;

    expect(text).toHaveClass('hd-fade', 'hd-play-load');
    expect(text.style.getPropertyValue('--hd-delay')).toBe('1200ms');
    expect(arrow).toHaveClass('hd-play-load');
    expect(parseInt(arrow.style.getPropertyValue('--hd-delay'), 10)).toBeGreaterThan(1200);
  });

  it('is static by default: no fade trigger, so it never starts invisible', () => {
    const { container } = render(<HandNote label='note' tone='green' arrow='curve' />);
    const text = container.querySelector('.font-annotation');

    expect(text).not.toHaveClass('hd-play-load');
    expect(text).not.toHaveClass('hd-play-reveal');
  });
});

describe('InkHeart', () => {
  it('is decoration: hidden, unfocusable, and cannot catch a click or a selection', () => {
    const { svg } = svgOf(<InkHeart tone='gold' className='size-8' />);
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveClass('pointer-events-none', 'select-none');
  });

  it.each([
    ['gold', 'text-secondary'],
    ['green', 'text-brand-green'],
  ] as const)(
    'draws in the %s ink for its ground, whatever colour a className asks for',
    (tone, colourClass) => {
      const { svg } = svgOf(<InkHeart tone={tone} className='text-accent-300' />);
      expect(svg).toHaveClass(colourClass);
      expect(svg).not.toHaveClass('text-accent-300');
    },
  );

  it('is one stroke that draws on as a fraction of its own length', () => {
    const { svg } = svgOf(<InkHeart tone='gold' />);
    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toHaveClass('hd-stroke');
    expect(paths[0]).toHaveAttribute('pathLength', '1');
    expect(paths[0]).toHaveAttribute('fill', 'none');
  });

  it('draws on page load only when asked, with its delay handed to the CSS', () => {
    const still = svgOf(<InkHeart tone='gold' />).svg;
    expect(still).not.toHaveClass('hd-play-load');

    const drawn = svgOf(<InkHeart tone='gold' play='load' delay={1600} />).svg;
    expect(drawn).toHaveClass('hd-play-load');
    expect(drawn.style.getPropertyValue('--hd-delay')).toBe('1600ms');
    expect(drawn.style.getPropertyValue('--hd-duration')).toBe('500ms');
  });

  it('does not mirror in RTL: a heart has no direction', () => {
    expect(svgOf(<InkHeart tone='gold' />).svg).not.toHaveClass('rtl:-scale-x-100');
  });
});

describe('Heroes Wall additions (DESIGN.md §19-E36)', () => {
  it('draws five rays by default and the middle three when asked', () => {
    expect(svgOf(<SparkBurst tone='green' />).svg.querySelectorAll('path')).toHaveLength(5);
    expect(svgOf(<SparkBurst tone='green' rays={3} />).svg.querySelectorAll('path')).toHaveLength(
      3,
    );
  });

  it('keeps the highlighter pink unless gold is asked for, with the word in primary ink either way', () => {
    const pink = render(<HighlighterMark>x</HighlighterMark>).container;
    expect(pink.querySelector('svg')).toHaveClass('text-accent-300');

    const gold = render(<HighlighterMark tone='gold'>planet</HighlighterMark>).container;
    expect(gold.querySelector('svg')).toHaveClass('text-secondary');
    expect(gold.querySelector('svg')).not.toHaveClass('text-accent-300');
    expect(gold.querySelector('.hd-word')).toHaveClass('text-primary-500');
  });

  it('the globe is decoration: hidden, unfocusable, inert, and named for what it is', () => {
    const { svg } = svgOf(<InkGlobe className='size-24' />);
    expect(svg).toHaveAttribute('data-mark', 'globe');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveClass('pointer-events-none', 'select-none');
    expect(svg).not.toHaveClass('rtl:-scale-x-100');
  });

  it('draws the globe in primary ink with seven gold rays over it', () => {
    const { svg } = svgOf(<InkGlobe />);
    const [rays, globe] = Array.from(svg.querySelectorAll('g'));
    expect(rays).toHaveClass('text-secondary');
    expect(rays?.querySelectorAll('path')).toHaveLength(7);
    expect(globe).toHaveClass('text-primary-500');
  });
});
