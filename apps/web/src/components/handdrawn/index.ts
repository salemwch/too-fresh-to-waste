/**
 * Hand-drawn marks for marketing pages (DESIGN.md §13.13, §13.14). No hooks
 * and no client-only code: each renders static SVG, so it works inside server
 * and client components alike. Any draw-on is CSS in globals.css.
 */
export { CircleMark } from './CircleMark';
export { HandNote } from './HandNote';
export { HighlighterMark } from './HighlighterMark';
export { InkBag } from './InkBag';
export { InkGlobe } from './InkGlobe';
export { InkGoal, type InkGoalName } from './InkGoal';
export { InkJar } from './InkJar';
export { InkHeart } from './InkHeart';
export { InkIcon, type InkIconName } from './InkIcon';
export { InkTick } from './InkTick';
export { MarkerUnderline } from './MarkerUnderline';
export { PenStrike } from './PenStrike';
export { Postmark } from './Postmark';
export { markWordIn, marks } from './rich';
export { SparkBurst } from './SparkBurst';
export { TapedPrint } from './TapedPrint';
export { MARK_DURATION } from './shared';
