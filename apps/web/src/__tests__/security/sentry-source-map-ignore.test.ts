/**
 * @jest-environment node
 *
 * Every Vercel build warned "could not determine a source map reference" for
 * Next's polyfill bundle: Turbopack hashes its name, so Sentry's built-in
 * `polyfills-*` skip never matches. These cases pin the patterns read from the
 * build manifest. That next.config.js hands them to Sentry is proven by the
 * Vercel build log, which no longer reports the polyfill file.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { polyfillUploadIgnorePatterns } from '../../../sentry-source-map-ignore';

const withManifest = (manifest: unknown): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-ignore-'));
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify(manifest));
  }
  return dir;
};

const forward = (p: string): string => p.replace(/\\/g, '/');

describe('polyfillUploadIgnorePatterns', () => {
  it('ignores each polyfill file by name anywhere under the build output', () => {
    const dir = withManifest({ polyfillFiles: ['static/chunks/0cz1d0mv5g_q7.js'] });

    expect(polyfillUploadIgnorePatterns(dir)).toEqual([`${forward(dir)}/**/0cz1d0mv5g_q7.js`]);
  });

  it('matches the file where Vercel puts it, under static/immutable/chunks', () => {
    const [pattern] = polyfillUploadIgnorePatterns(
      withManifest({ polyfillFiles: ['static/chunks/0c0hxoamwjsbw.js'] }),
    );
    const base = (pattern ?? '').replace('/**/0c0hxoamwjsbw.js', '');

    expect(
      path.matchesGlob(`${base}/static/immutable/chunks/0c0hxoamwjsbw.js`, pattern ?? ''),
    ).toBe(true);
    expect(path.matchesGlob(`${base}/static/chunks/0c0hxoamwjsbw.js`, pattern ?? '')).toBe(true);
    expect(path.matchesGlob(`${base}/static/chunks/0c0hxoamwjsbx.js`, pattern ?? '')).toBe(false);
  });

  it('skips non-script entries, so a stylesheet can never hide a script', () => {
    const dir = withManifest({ polyfillFiles: ['static/chunks/a.css', 42, 'static/chunks/b.js'] });

    expect(polyfillUploadIgnorePatterns(dir)).toEqual([`${forward(dir)}/**/b.js`]);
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
