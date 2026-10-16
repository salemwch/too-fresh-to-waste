/**
 * @jest-environment node
 *
 * Every Vercel build warned "could not determine a source map reference" for
 * Next's polyfill bundle. Two fixes that matched it by absolute path still
 * warned on Vercel, because the Turbopack upload passes `ignore` to
 * `sentry-cli --ignore`, which matches relative to the folder it walks. So the
 * patterns are checked here by the real sentry-cli (dry run, nothing leaves the
 * machine), against the layout Vercel produces.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { polyfillUploadIgnorePatterns } from '../../../sentry-source-map-ignore';

const tempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-ignore-'));

const withManifest = (manifest: unknown): string => {
  const dir = tempDir();
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify(manifest));
  }
  return dir;
};

/** The sentry-cli binary @sentry/nextjs uploads with. */
const sentryCliPath = (): string => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- resolved through @sentry/nextjs, the package that runs it
  const cli = require(
    require.resolve('@sentry/cli', {
      paths: [path.dirname(require.resolve('@sentry/nextjs/package.json'))],
    }),
  ) as { getPath: () => string };
  return cli.getPath();
};

/** Output of `sentry-cli sourcemaps inject --dry-run` over a folder. */
const sentryCliSees = (folder: string, ignore: string[]): string =>
  execFileSync(
    sentryCliPath(),
    ['sourcemaps', 'inject', '--dry-run', ...ignore.flatMap(p => ['--ignore', p]), folder],
    { encoding: 'utf8', env: { ...process.env, SENTRY_LOG_LEVEL: 'error' } },
  );

describe('polyfillUploadIgnorePatterns', () => {
  it('ignores each polyfill file by name at any depth', () => {
    const dir = withManifest({ polyfillFiles: ['static/chunks/0cz1d0mv5g_q7.js'] });

    expect(polyfillUploadIgnorePatterns(dir)).toEqual(['**/0cz1d0mv5g_q7.js']);
  });

  it('makes sentry-cli skip the polyfill where Vercel puts it, and nothing else', () => {
    const out = tempDir();
    const chunks = path.join(out, 'static', 'immutable', 'chunks');
    fs.mkdirSync(chunks, { recursive: true });
    fs.writeFileSync(path.join(chunks, '0c0hxoamwjsbw.js'), '!function(){}();\n');
    fs.writeFileSync(path.join(chunks, 'app.js'), 'console.log(1);\n');
    fs.writeFileSync(
      path.join(out, 'build-manifest.json'),
      '{"polyfillFiles":["static/chunks/0c0hxoamwjsbw.js"]}',
    );

    const patterns = polyfillUploadIgnorePatterns(out);

    // Control: without the patterns, sentry-cli does walk the file.
    expect(sentryCliSees(path.join(out, 'static'), [])).toContain('0c0hxoamwjsbw.js');
    const seen = sentryCliSees(path.join(out, 'static'), patterns);
    expect(seen).not.toContain('0c0hxoamwjsbw.js');
    expect(seen).toContain('app.js');
  });

  it('skips non-script entries, so a stylesheet can never hide a script', () => {
    const dir = withManifest({ polyfillFiles: ['static/chunks/a.css', 42, 'static/chunks/b.js'] });

    expect(polyfillUploadIgnorePatterns(dir)).toEqual(['**/b.js']);
  });

  it.each([
    ['no manifest', undefined],
    ['a manifest without polyfillFiles', { pages: {} }],
    ['polyfillFiles that is not a list', { polyfillFiles: 'static/chunks/x.js' }],
  ])('returns nothing for %s, rather than failing the build', (_case, manifest) => {
    expect(polyfillUploadIgnorePatterns(withManifest(manifest))).toEqual([]);
  });

  it('returns nothing for a manifest that is not JSON', () => {
    const dir = withManifest(undefined);
    fs.writeFileSync(path.join(dir, 'build-manifest.json'), '{not json');

    expect(polyfillUploadIgnorePatterns(dir)).toEqual([]);
  });
});
