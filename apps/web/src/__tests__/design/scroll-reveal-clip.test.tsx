/**
 * Every component that slides content in from the side must clip its own
 * horizontal overflow.
 *
 * `.sr-left` / `.sr-right` (globals.css) start 60px to the side and stay there
 * until their section scrolls into view. On 2026-10-18 that made the homepage
 * 36px wider than a 360px phone: Android Chrome widened the page around them
 * despite `overflow-x: clip` on `<html>`, and the whole page slid sideways.
 * The fix is `overflow-x-clip` on the section that holds them.
 *
 * The browser proof is tests/visual/no-horizontal-overflow.spec.ts, which is
 * not part of CI. This suite is: it renders each component and checks that
 * every sideways element sits inside a clipping section, and it finds new
 * users of the classes by itself so a new component cannot skip the check.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import AudienceSplit from '@/components/sections/AudienceSplit';
import Section3Animated from '@/components/sections/Section3Animated';
import Section5 from '@/components/sections/Section5';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const SRC = join(__dirname, '..', '..');
/** Names the classes in its selector to watch them; renders none. */
const DEFINES_ONLY = new Set(['components/motion/ScrollRevealObserver.tsx']);
const SIDEWAYS_ENTRANCE = /\bsr-(?:left|right)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx$/.test(entry.name) ? [path] : [];
  });
}

/** The components rendered below, by source path relative to src/. */
const RENDERED: Record<string, ReactElement> = {
  'components/sections/AudienceSplit.tsx': <AudienceSplit />,
  'components/sections/Section3Animated.tsx': <Section3Animated />,
  'components/sections/Section5.tsx': <Section5 />,
};

describe('sideways scroll-reveal entrances are clipped', () => {
  it('every component using them is covered by this suite', () => {
    const users = sourceFiles(SRC)
      .filter(file => SIDEWAYS_ENTRANCE.test(readFileSync(file, 'utf8')))
      .map(file => relative(SRC, file).replaceAll('\\', '/'))
      .filter(file => !DEFINES_ONLY.has(file))
      .sort();

    // A new user of sr-left / sr-right must be added to RENDERED.
    expect(users).toEqual(Object.keys(RENDERED).sort());
  });

  it.each(Object.entries(RENDERED))(
    '%s: every sideways element sits inside a section that clips',
    (_file, ui) => {
      const { container } = render(
        <NextIntlClientProvider locale='en' messages={en}>
          {ui}
        </NextIntlClientProvider>,
      );
      const sideways = container.querySelectorAll('.sr-left, .sr-right');

      expect(sideways.length).toBeGreaterThan(0);
      for (const element of Array.from(sideways)) {
        expect(element.closest('section')).toHaveClass('overflow-x-clip');
      }
    },
  );
});
