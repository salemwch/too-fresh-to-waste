/**
 * The wave dividers between marketing sections (`SectionWave`).
 *
 * The grey line under a wave came from two things, and each has a check here:
 * the wave ending exactly on the section's edge (it must overhang by a pixel),
 * and the section clipping that overhang (at a fractional zoom such as 125%,
 * a clip edge lands mid device pixel and the line comes back). The second is
 * a property of every page that uses a wave, so the pages are swept.
 */
import { render } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { SectionWave } from '../SectionWave';

const SRC = join(__dirname, '..', '..', '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : walk(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

const USERS = walk(SRC).filter(
  file => !file.endsWith('SectionWave.tsx') && readFileSync(file, 'utf8').includes('<SectionWave'),
);

describe('SectionWave', () => {
  it.each([
    ['foot', 'overlay', '-bottom-px'],
    ['head', 'overlay', '-top-px'],
    ['foot-shallow', 'overlay', '-bottom-px'],
    ['foot', 'flow', 'top-px'],
    ['head', 'flow', '-top-px'],
  ] as const)('a %s wave (%s) overhangs the section edge by a pixel', (shape, placement, cls) => {
    const { container } = render(
      <SectionWave shape={shape} fill='fill-white' placement={placement} />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className.split(' ')).toContain(cls);
    expect(wrapper).toHaveAttribute('aria-hidden', 'true');
  });

  it('paints in a colour token, never a raw hex', () => {
    const { container } = render(<SectionWave shape='foot' fill='fill-cream' />);
    const path = container.querySelector('path') as SVGPathElement;
    expect(path.getAttribute('class')).toBe('fill-cream');
    expect(path.hasAttribute('fill')).toBe(false);
  });

  it('is used by the marketing pages (the sweep below has something to check)', () => {
    expect(USERS.length).toBeGreaterThanOrEqual(5);
  });

  describe.each(USERS.map(file => [relative(SRC, file), file]))('%s', (_, file) => {
    it('never puts a wave inside a section that clips vertically', () => {
      const source = readFileSync(file, 'utf8');
      const offenders: string[] = [];
      for (
        let at = source.indexOf('<SectionWave');
        at >= 0;
        at = source.indexOf('<SectionWave', at + 1)
      ) {
        const open = source.lastIndexOf('<section', at);
        const close = source.lastIndexOf('</section>', at);
        // The wave sits outside any section (a band of its own): nothing clips it.
        if (open < 0 || close > open) continue;
        const tag = source.slice(open, source.indexOf('>', open));
        if (/\boverflow-(hidden|clip)\b|\boverflow-y-(hidden|clip)\b/.test(tag)) {
          offenders.push(tag.replace(/\s+/g, ' ').slice(0, 120));
        }
      }
      expect(offenders).toEqual([]);
    });
  });
});
