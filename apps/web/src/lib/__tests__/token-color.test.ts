import { tokenColor } from '../token-color';
import { mapTokenColor } from '../google-maps';

/**
 * A design token as a colour string, for the code that paints without
 * Tailwind classes (Recharts' SVG props, the Maps API). `globals.css` stores a
 * token as HSL components, `186 41% 20%`.
 */

const root = document.documentElement;
afterEach(() => {
  root.style.removeProperty('--primary');
});

describe('tokenColor', () => {
  it('reads the token from the page, so a theme change is the colour drawn', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    expect(tokenColor('primary')).toBe('hsl(186, 41%, 20%)');

    root.style.setProperty('--primary', '186 40% 52%');
    expect(tokenColor('primary')).toBe('hsl(186, 40%, 52%)');
  });

  it('carries an opacity step', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    expect(tokenColor('primary', 0.2)).toBe('hsla(186, 41%, 20%, 0.2)');
    expect(tokenColor('primary', 0.6)).toBe('hsla(186, 41%, 20%, 0.6)');
  });

  it('is undefined when the page has no such token, so the library keeps its default', () => {
    expect(tokenColor('primary')).toBeUndefined();
    expect(tokenColor('primary', 0.2)).toBeUndefined();
  });

  it('is the one reader the maps use too', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    expect(mapTokenColor('primary')).toBe(tokenColor('primary'));
  });
});
