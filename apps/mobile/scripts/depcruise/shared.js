/**
 * What both dependency-cruiser configs share. They run from apps/mobile
 * (`pnpm check:deps`), so every path here is relative to it.
 * ADR: docs/decisions/0003-mobile-dependency-rules.md
 */

/** Tests, snapshots and mocks: never part of the shipped module graph. */
const TEST_FILES = '(^|/)(__tests__|__snapshots__|__mocks__)/|\\.test\\.[jt]sx?$';

/** @type {import('dependency-cruiser').ICruiseOptions} */
const options = {
  doNotFollow: { path: 'node_modules' },
  exclude: { path: '^src/assets/' },
  tsPreCompilationDeps: true,
  // Resolves `@/` and `@foodwaste/shared` exactly as tsc does.
  tsConfig: { fileName: 'tsconfig.json' },
  enhancedResolveOptions: {
    exportsFields: ['exports'],
    conditionNames: ['react-native', 'import', 'require', 'default', 'types'],
    mainFields: ['react-native', 'module', 'main', 'types', 'typings'],
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
  },
  skipAnalysisNotInRules: true,
};

module.exports = { TEST_FILES, options };
