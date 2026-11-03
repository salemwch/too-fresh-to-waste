/**
 * Guards resolver.blockList in metro.config.js.
 *
 * A pattern written with `\/` matches only forward slashes, so it behaved one
 * way on Windows (where release builds were made) and another on Linux CI and
 * macOS. `/\/build\//` meant "this app's native build output" and on Linux
 * also blocked every node_modules/<pkg>/build/: @sentry/react, @tanstack/* and
 * socket.io-client resolve to files there, and `check:release-bundle` failed
 * in CI while passing on every Windows machine (2026-11-03). Each case below
 * runs with both separators, so the platform the suite runs on no longer
 * decides the answer.
 */
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const metroConfig = require('../../metro.config.js') as { resolver: { blockList: RegExp[] } };

const projectRoot = path.resolve(__dirname, '../..');
const workspaceRoot = path.resolve(projectRoot, '../..');

const blocked = (file: string): boolean =>
  metroConfig.resolver.blockList.some(pattern => pattern.test(file));

/** The same absolute path with forward slashes and with backslashes. */
const bothSeparators = (file: string): [string, string] => [
  file.replace(/\\/g, '/'),
  file.replace(/\//g, '\\'),
];

describe('Metro blockList', () => {
  it.each([
    'node_modules/@sentry/react/build/cjs/index.js',
    'node_modules/@tanstack/react-query/build/modern/index.js',
    'node_modules/socket.io-client/build/esm/index.js',
  ])('resolves a package that ships its code in build/: %s', relative => {
    for (const file of bothSeparators(path.join(workspaceRoot, relative))) {
      expect(blocked(file)).toBe(false);
    }
  });

  it.each(['android/app/build/generated/x.js', 'ios/build/x.js', 'build/x.js'])(
    "never resolves from this app's native build output: %s",
    relative => {
      for (const file of bothSeparators(path.join(projectRoot, relative))) {
        expect(blocked(file)).toBe(true);
      }
    },
  );

  it.each([
    'src/__tests__/x.ts',
    'src/__mocks__/x.ts',
    'docs/x.js',
    '.worktrees/x/package.json',
    '.vscode/x.js',
  ])('skips %s with either separator', relative => {
    for (const file of bothSeparators(path.join(projectRoot, relative))) {
      expect(blocked(file)).toBe(true);
    }
  });

  it('resolves the app source itself', () => {
    for (const file of bothSeparators(path.join(projectRoot, 'src/App.tsx'))) {
      expect(blocked(file)).toBe(false);
    }
  });
});
