/**
 * Ink pieces (DESIGN.md §13.16): hand-drawn pieces that carry content.
 *
 * Asserted here is each piece's contract with the page: it is decoration,
 * it keeps its tone whatever className a caller passes, it mirrors in RTL
 * only where the gesture has a direction, and the struck price on
 * /how-to-collect tells screen readers the same figures it shows.
 */
import { render } from '@testing-library/react';

import {
  InkGoal,
  InkIcon,
  InkTick,
  PenStrike,
  Postmark,
  TapedPrint,
  type InkGoalName,
  type InkIconName,
} from '..';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import type { ReactElement } from 'react';

const svgOf = (ui: ReactElement) => {
  const { container } = render(ui);
  const svg = container.querySelector('svg');
  if (!svg) throw new Error('no <svg> rendered');
  return { container, svg };
};

const expectDecoration = (svg: SVGSVGElement) => {
  expect(svg).toHaveAttribute('aria-hidden', 'true');
  expect(svg).toHaveAttribute('focusable', 'false');
};

describe('PenStrike', () => {
  it('leaves the old price as the only text, with the strokes hidden from assistive tech', () => {
    const { container, svg } = svgOf(<PenStrike tone='green'>10,00 TND</PenStrike>);

    expectDecoration(svg);
    expect(svg).toHaveAttribute('data-mark', 'strike');
    expect(svg.textContent).toBe('');
    expect(container.textContent).toBe('10,00 TND');
  });

  it('hangs off the word itself, so the em geometry follows the type', () => {
    const { container, svg } = svgOf(<PenStrike tone='green'>10,00 TND</PenStrike>);

    expect(svg.parentElement).toBe(container.firstElementChild);
    expect(svg.parentElement).toHaveClass('hd-word');
    expect(svg).toHaveClass('hd-svg', 'hd-svg--strike');
  });

  it('is two pen strokes that draw on as fractions of their own length', () => {
    const paths = svgOf(<PenStrike tone='green'>x</PenStrike>).svg.querySelectorAll('path');

    expect(paths).toHaveLength(2);
    paths.forEach(path => {
      expect(path).toHaveClass('hd-stroke');
      expect(path).toHaveAttribute('pathLength', '1');
    });
  });

  it('mirrors in RTL, where the hand starts at the right', () => {
    expect(svgOf(<PenStrike tone='green'>x</PenStrike>).svg).toHaveClass('rtl:-scale-x-100');
  });

  it('is static unless asked to draw on reveal', () => {
    expect(svgOf(<PenStrike tone='green'>x</PenStrike>).svg).not.toHaveClass('hd-play-reveal');
    expect(
      svgOf(
        <PenStrike tone='green' play='reveal'>
          x
        </PenStrike>,
      ).svg,
    ).toHaveClass('hd-play-reveal');
  });
});

describe('InkTick', () => {
  const pathOf = (index: number) =>
    svgOf(<InkTick tone='green' index={index} />)
      .svg.querySelector('path')
      ?.getAttribute('d');

  it('is decoration that cannot catch a click or a selection', () => {
    const { svg } = svgOf(<InkTick tone='green' />);

    expectDecoration(svg);
    expect(svg).toHaveClass('pointer-events-none', 'select-none');
  });

  it('alternates two hands down a list, so neighbours never look stamped', () => {
    expect(pathOf(0)).not.toBe(pathOf(1));
    expect(pathOf(2)).toBe(pathOf(0));
    expect(pathOf(3)).toBe(pathOf(1));
  });

  it('keeps its tone even when a className asks for another colour', () => {
    const { svg } = svgOf(<InkTick tone='green' className='text-white size-4' />);

    expect(svg).toHaveClass('text-brand-green', 'size-4');
    expect(svg).not.toHaveClass('text-white');
  });

  it('does not mirror in RTL: a tick reads the same both ways', () => {
    expect(svgOf(<InkTick tone='green' />).svg.getAttribute('class')).not.toMatch(/rtl:/);
  });
});

describe('InkIcon', () => {
  const NAMES: InkIconName[] = [
    'envelope',
    'chat',
    'pin',
    'globe',
    'trophy',
    'wallet',
    'store',
    'basket',
  ];

  it.each(NAMES)('%s is a pen drawing of several strokes, named for what it is', name => {
    const { svg } = svgOf(<InkIcon name={name} tone='green' />);

    expectDecoration(svg);
    expect(svg).toHaveAttribute('data-icon', name);
    expect(svg.querySelectorAll('path').length).toBeGreaterThanOrEqual(3);
  });

  it('never animates: no draw-on stroke and no play trigger', () => {
    for (const name of NAMES) {
      const { svg } = svgOf(<InkIcon name={name} tone='gold' />);
      expect(svg.querySelector('.hd-stroke')).toBeNull();
      expect(svg.getAttribute('class')).not.toMatch(/hd-play/);
    }
  });

  it('keeps its tone over a caller colour, and does not mirror in RTL', () => {
    const { svg } = svgOf(<InkIcon name='store' tone='cream' className='text-secondary size-10' />);

    expect(svg).toHaveClass('text-brand-cream', 'size-10');
    expect(svg).not.toHaveClass('text-secondary');
    expect(svg.getAttribute('class')).not.toMatch(/rtl:/);
  });
});

describe('TapedPrint', () => {
  it('holds the photo, with the tape as hidden decoration over it', () => {
    const { container, getByAltText } = render(
      <TapedPrint className='h-64'>
        <img src='/x.webp' alt='A bag of bread' />
      </TapedPrint>,
    );
    const print = container.firstElementChild;
    const tape = container.querySelector('.hd-tape');

    expect(getByAltText('A bag of bread')).toBeInTheDocument();
    expect(print).toHaveClass('h-64', 'bg-white');
    expect(tape).toHaveAttribute('aria-hidden', 'true');
  });

  it('leans with the reading direction', () => {
    const { container } = render(
      <TapedPrint>
        <img src='/x.webp' alt='' />
      </TapedPrint>,
    );

    expect(container.firstElementChild).toHaveClass('-rotate-1', 'rtl:rotate-1');
  });
});

describe('Postmark', () => {
  const stamp = (ring = 'SOUSSE · 4013 · TUNISIE ·') =>
    svgOf(<Postmark ring={ring} center='Messadine' tone='green' />).svg;

  it('is decoration: the address it carries is printed beside it as text', () => {
    const svg = stamp();

    expectDecoration(svg);
    expect(svg).toHaveAttribute('data-mark', 'postmark');
    expect(svg.textContent).toContain('SOUSSE · 4013 · TUNISIE ·');
    expect(svg.textContent).toContain('Messadine');
  });

  it('runs the lettering along its own ring', () => {
    const svg = stamp();
    const ringPath = svg.querySelector('defs path');
    const textPath = svg.querySelector('textPath');

    expect(ringPath).not.toBeNull();
    expect(textPath).toHaveAttribute('href', `#${ringPath?.getAttribute('id') ?? 'missing'}`);
  });

  it('anchors the lettering at the middle of the ring, or Arabic falls off the path', () => {
    const svg = stamp('سوسة · 4013 · تونس ·');
    const textPath = svg.querySelector('textPath');

    expect(textPath).toHaveAttribute('startOffset', '50%');
    expect(textPath?.parentElement).toHaveAttribute('text-anchor', 'middle');
  });

  it('is pressed a little crooked, the other way in RTL', () => {
    expect(stamp()).toHaveClass('-rotate-12', 'rtl:rotate-12');
  });
});

/**
 * The /how-to-collect price pair. Screen readers hear `label`, sighted readers
 * see `was` and `now`; drive all three locales from one table so a figure
 * edited in one place and not the other fails here.
 */
describe.each([
  ['fr', fr],
  ['en', en],
  ['ar', ar],
] as const)('/how-to-collect struck price (%s)', (_locale, messages) => {
  const steps = messages.howToCollect.steps as ReadonlyArray<{
    n: string;
    price?: { was: string; now: string; caption: string; label: string };
  }>;

  it('appears on the offer-details step only (one strike per page)', () => {
    const priced = steps.filter(step => step.price !== undefined).map(step => step.n);
    expect(priced).toEqual(['02']);
  });

  it('says the same figures to screen readers as it shows', () => {
    const price = steps.find(step => step.price)?.price;
    if (!price) throw new Error('no price on any step');

    expect(price.label).toContain(price.was);
    expect(price.label).toContain(price.now);
    expect(price.caption.length).toBeGreaterThan(0);
  });
});

describe('InkGoal', () => {
  const NAMES: InkGoalName[] = ['tshirt', 'pants', 'shoes', 'schoolbag', 'medicine'];

  it.each(NAMES)('%s is a pen drawing of several strokes, named for what it is', name => {
    const { svg } = svgOf(<InkGoal name={name} tone='green' />);

    expectDecoration(svg);
    expect(svg).toHaveAttribute('data-mark', 'goal');
    expect(svg).toHaveAttribute('data-goal', name);
    expect(svg.querySelectorAll('path').length).toBeGreaterThanOrEqual(3);
    svg.querySelectorAll('path').forEach(path => {
      expect(path).toHaveAttribute('stroke', 'currentColor');
      expect(path).toHaveAttribute('fill', 'none');
    });
  });

  it('draws five different things', () => {
    const drawings = NAMES.map(name => svgOf(<InkGoal name={name} tone='green' />).svg.innerHTML);
    expect(new Set(drawings).size).toBe(NAMES.length);
  });

  it('keeps its tone whatever className a caller passes, and never animates or mirrors', () => {
    const { svg } = svgOf(<InkGoal name='shoes' tone='green' className='size-16 text-secondary' />);

    expect(svg).toHaveClass('text-brand-green', 'size-16');
    expect(svg).not.toHaveClass('text-secondary');
    expect(svg.querySelector('.hd-stroke')).toBeNull();
    expect(svg.getAttribute('class')).not.toMatch(/hd-play|rtl:/);
  });
});
