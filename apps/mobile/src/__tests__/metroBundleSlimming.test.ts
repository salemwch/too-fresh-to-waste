/**
 * The two size rules in metro.config.js's resolveRequest, at the layer where
 * they act (module resolution):
 *
 * - the Ionicons glyph map resolves to the app's cut map on Android, and that
 *   map agrees with the shipped font (iconFontSubset.test.ts checks the font);
 * - every react-hook-form request resolves as an ESM import, so the CommonJS
 *   copy @hookform/resolvers would pull in never joins the bundle.
 *
 * check:release-bundle proves the result on the real bundle.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Resolution = { type: 'empty' } | { type: 'sourceFile'; filePath: string };
interface ResolutionContext {
  originModulePath: string;
  isESMImport?: boolean;
  resolveRequest: (
    context: ResolutionContext,
    moduleName: string,
    platform: string | null,
  ) => Resolution;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const metroConfig = require('../../metro.config.js') as {
  resolver: {
    resolveRequest: (
      context: ResolutionContext,
      moduleName: string,
      platform: string | null,
    ) => Resolution;
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const iconScan = require('../../scripts/lib/iconScan.js') as {
  scanUsedIconNames: () => string[];
  loadGlyphMap: () => Record<string, number>;
  SUBSET_GLYPHMAP_PATH: string;
};

const IONICONS_INDEX = join(
  'C:',
  'WFA',
  'node_modules',
  '@react-native-vector-icons',
  'ionicons',
  'lib',
  'module',
  'index.js',
);
const resolve = (moduleName: string, originModulePath: string, platform: string) => {
  const delegate = jest.fn((_ctx: ResolutionContext) => ({
    type: 'sourceFile' as const,
    filePath: '/delegated.js',
  }));
  const result = metroConfig.resolver.resolveRequest(
    { originModulePath, isESMImport: false, resolveRequest: delegate },
    moduleName,
    platform,
  );
  return { result, delegate };
};

describe('Ionicons glyph map', () => {
  it('resolves the package glyph map to the cut map on Android', () => {
    const { result, delegate } = resolve(
      '../../glyphmaps/Ionicons.json',
      IONICONS_INDEX,
      'android',
    );
    expect(result).toEqual({ type: 'sourceFile', filePath: iconScan.SUBSET_GLYPHMAP_PATH });
    expect(delegate).not.toHaveBeenCalled();
  });

  it('leaves iOS and other packages to normal resolution', () => {
    expect(resolve('../../glyphmaps/Ionicons.json', IONICONS_INDEX, 'ios').result).toEqual({
      type: 'sourceFile',
      filePath: '/delegated.js',
    });
    const other = join('C:', 'WFA', 'node_modules', 'other', 'index.js');
    expect(resolve('../../glyphmaps/Ionicons.json', other, 'android').delegate).toHaveBeenCalled();
  });

  it('cut map holds exactly the scanned names, at the upstream codepoints', () => {
    const cut = JSON.parse(readFileSync(iconScan.SUBSET_GLYPHMAP_PATH, 'utf8')) as Record<
      string,
      number
    >;
    const full = iconScan.loadGlyphMap();
    const used = iconScan.scanUsedIconNames();
    // Fix: pnpm --filter @foodwaste/mobile assets:subset-icons, commit both outputs.
    expect(Object.keys(cut).sort()).toEqual(used);
    expect(Object.entries(cut).filter(([name, cp]) => full[name] !== cp)).toEqual([]);
  });
});

describe('react-hook-form', () => {
  it('resolves every request as an ESM import, CommonJS callers included', () => {
    const resolvers = join(
      'C:',
      'WFA',
      'node_modules',
      '@hookform',
      'resolvers',
      'dist',
      'resolvers.js',
    );
    const { delegate } = resolve('react-hook-form', resolvers, 'android');
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(delegate.mock.calls[0]![0].isESMImport).toBe(true);
  });

  it('does not touch other packages', () => {
    const { delegate } = resolve('react-hook-form-extra', IONICONS_INDEX, 'android');
    expect(delegate.mock.calls[0]![0].isESMImport).toBe(false);
  });
});
