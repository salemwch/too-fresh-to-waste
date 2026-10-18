import { cn } from '@/lib/utils';

import { PenArrow, type PenArrowVariant } from './PenArrow';
import {
  MARK_DURATION,
  PLAY_CLASS,
  TONE_CLASS,
  timingStyle,
  type MarkTiming,
  type MarkTone,
} from './shared';

interface HandNoteProps extends MarkTiming {
  label: string;
  tone: MarkTone;
  /**
   * `curve` and `down` stack the note above its arrow; `back` sets the arrow
   * beside the note, pointing back toward the reading start; `up` sets it
   * beside the note too, its tail on the note's baseline, curling up onto a
   * target above; `ahead` sets it after the note, pointing on toward the
   * reading end.
   */
  arrow: PenArrowVariant;
  className?: string;
}

/** The arrow starts once the note has mostly faded in. */
const ARROW_LAG_MS = 200;

/**
 * A note written beside something, with a pen arrow pointing at it (DESIGN.md
 * §13.13). The note is decoration, never a link and never the only place a
 * fact is stated, so the whole thing stays out of the accessibility tree and
 * takes no clicks or selection from whatever it sits over.
 */
export function HandNote({
  label,
  tone,
  arrow,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
  className,
}: HandNoteProps) {
  const beside = arrow === 'back' || arrow === 'up' || arrow === 'ahead';
  const penFirst = arrow === 'back' || arrow === 'up';
  const pen = (
    <PenArrow variant={arrow} play={play} delay={delay + ARROW_LAG_MS} duration={duration} />
  );

  return (
    <span
      data-mark='note'
      aria-hidden='true'
      className={cn(
        'pointer-events-none flex select-none',
        beside ? 'flex-row gap-xs' : 'flex-col',
        arrow === 'back' || arrow === 'ahead' ? 'items-center' : '',
        arrow === 'up' ? 'items-end' : '',
        arrow === 'down' ? 'items-center' : '',
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
    >
      {penFirst ? pen : null}
      <span
        className={cn(
          'hd-fade font-annotation text-xl sm:text-2xl md:text-3xl font-semibold leading-none whitespace-nowrap -rotate-3 rtl:rotate-3',
          // Aref Ruqaa's tails hang well below a leading-none line, into an
          // arrow stacked under it. Caveat's do not, so only RTL gets room.
          beside ? '' : 'rtl:pb-sm',
          PLAY_CLASS[play],
        )}
        style={timingStyle(delay)}
      >
        {label}
      </span>
      {penFirst ? null : pen}
    </span>
  );
}
