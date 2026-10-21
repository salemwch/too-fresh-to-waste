import 'react';

/**
 * CSS custom properties in `style` props (e.g. the font stacks set on <html>,
 * lib/font-stacks.ts), typed instead of cast.
 */
declare module 'react' {
  interface CSSProperties {
    [customProperty: `--${string}`]: string | number | undefined;
  }
}
