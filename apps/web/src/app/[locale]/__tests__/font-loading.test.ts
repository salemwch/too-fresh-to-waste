/**
 * Which faces the root layout asks next/font to preload, read from the calls
 * the layout module really makes when it loads (next/font/google is replaced
 * by a recorder), not from its source text.
 *
 * Measured on the home page (2026-10-27, Lighthouse 13.5, DevTools throttling,
 * 3 runs): without the two text-face preloads LCP fell 2.13 -> 1.90 s, but
 * each face then landed after first paint and forced its own full-page layout,
 * and TBT rose ~400 ms. The decorative and Arabic faces stay off the preload:
 * one only decorates, the other is only needed on `ar`, and each preload
 * shares the connection with the stylesheet that first paint waits for.
 */
type FontCall = { family: string; options: { preload?: boolean; display?: string } };

const calls: FontCall[] = [];

jest.mock('next/font/google', () => {
  const face = (family: string) => (options: FontCall['options']) => {
    calls.push({ family, options });
    return { className: family, variable: `--${family}`, style: { fontFamily: family } };
  };
  return new Proxy({}, { get: (_target, family: string) => face(family) });
});
jest.mock('@vercel/analytics/next', () => ({ Analytics: () => null }));
jest.mock('@vercel/speed-insights/next', () => ({ SpeedInsights: () => null }));

beforeAll(async () => {
  await import('../layout');
});

const preloadOf = (family: string) => {
  const call = calls.find(entry => entry.family === family);
  if (!call) throw new Error(`the layout loads no ${family}`);
  return call.options.preload;
};

describe('root layout font loading', () => {
  it.each(['Quicksand', 'Comfortaa'])(
    'preloads %s, a text face on every page, so it lands with the stylesheet',
    family => {
      expect(preloadOf(family)).toBe(true);
    },
  );

  it.each(['Noto_Sans_Arabic', 'Caveat', 'Aref_Ruqaa'])('does not preload %s', family => {
    expect(preloadOf(family)).toBe(false);
  });

  it('preloads nothing else', () => {
    expect(calls.filter(call => call.options.preload !== false).map(call => call.family)).toEqual([
      'Quicksand',
      'Comfortaa',
    ]);
  });

  it('swaps every face in, so no text waits invisible for a font', () => {
    expect(calls.every(call => call.options.display === 'swap')).toBe(true);
  });
});
