/**
 * The shared ticker's loop. jsdom has no layout and no media queries, so these
 * read the classes and the keyframes that carry each rule; the arithmetic in
 * each test name is what those classes do in a browser.
 */
import { render } from '@testing-library/react';

import tailwindConfig from '../../../../tailwind.config';
import { MarqueeTicker } from '../MarqueeTicker';

const LINES = ['Turn surplus into revenue - today', 'Join a growing partner network'];
const TONES = ['green', 'deep', 'parcless'] as const;

const keyframes = tailwindConfig.theme?.extend?.keyframes as Record<
  string,
  { from: { transform: string }; to: { transform: string } }
>;

const renderTicker = (tone: (typeof TONES)[number]) => {
  const { container } = render(<MarqueeTicker lines={LINES} tone={tone} />);
  const track = container.querySelector('[class*="animate-marquee-fw"]') as HTMLElement;
  const copies = Array.from(container.querySelectorAll<HTMLElement>('[data-marquee-copy]'));
  return { track, copies };
};

describe.each(TONES)('%s ticker', tone => {
  it('slides right by half in Arabic, where the row starts at the right edge, so no half-loop is left empty (class + keyframe level: no layout in jsdom)', () => {
    const { track } = renderTicker(tone);

    // Left to right: the row starts at the left edge and slides left by one copy.
    expect(keyframes['marquee-fw']?.to.transform).toBe('translateX(-50%)');
    // Right to left the row hangs from the right edge, so sliding left would
    // pull it off the screen for half of every loop. It slides right instead.
    expect(keyframes['marquee-fw-rtl']?.from.transform).toBe('translateX(0)');
    expect(keyframes['marquee-fw-rtl']?.to.transform).toBe('translateX(50%)');
    expect(track).toHaveClass('rtl:motion-safe:animate-marquee-fw-rtl');
  });

  it('puts the space between the two copies inside each copy, so half the row is exactly one copy and the loop has no jump', () => {
    const { track, copies } = renderTicker(tone);

    // A gap on the track would make the row 2 copies + 1 gap wide, and -50%
    // would then fall half a gap short of the second copy.
    expect(track.className).not.toMatch(/(^|\s)gap-/);
    expect(copies).toHaveLength(2);
    copies.forEach(copy => expect(copy.className).toMatch(/(^|\s)pe-\w+/));
  });

  it('lets a long line wrap when it stands still, instead of running off a narrow screen (class level: no layout in jsdom)', () => {
    const { track } = renderTicker(tone);

    // `whitespace-nowrap` is inherited by every line, so the wrapping copy
    // alone could not break a line longer than the screen.
    expect(track).toHaveClass('whitespace-nowrap', 'motion-reduce:whitespace-normal');
  });
});
