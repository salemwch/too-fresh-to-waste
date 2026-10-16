/**
 * Files the Sentry source-map upload must skip because Next.js ships them with
 * no source map.
 *
 * Next serves a prebuilt, minified `polyfill-nomodule` bundle (core-js and a
 * fetch polyfill) to browsers without ES modules. It has no source map. Sentry
 * already skips it under the webpack name `static/chunks/polyfills-*`, but
 * Turbopack names it by content hash (`static/chunks/0cz1d0mv5g_q7.js`), so
 * that pattern never matches and every Vercel build warned:
 *
 *   could not determine a source map reference (Could not auto-detect
 *   referenced sourcemap for ~/0c0hxoamwjsbw.js)
 *
 * Unfixed in @sentry/nextjs 10.76.2 and 11.8.0 (getBuildPluginOptions.js). The
 * name is only known once Next has compiled, so it is read from the build
 * manifest's `polyfillFiles` in `compiler.runAfterProductionCompile`, which
 * Sentry runs before its own upload with the same options object.
 *
 * Matched by file name anywhere under the build output, not by the manifest's
 * path: the first version used that path and Vercel still warned, while serving
 * the file from `static/immutable/chunks/` ("Applying modifyConfig from
 * Vercel"). The name is a content hash, so it cannot match any other file.
 *
 * Kept out of next.config.js so it can be unit tested
 * (src/__tests__/security/sentry-source-map-ignore.test.ts).
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * Absolute upload-ignore globs for the polyfill files of one build, in the
 * forward-slash form Sentry matches against, by file name at any depth.
 *
 * Returns [] when there is no manifest or it has no polyfill list: a missing
 * entry must never fail the build, only leave the warning.
 *
 * @param {string} distDir absolute path of the Next build output (`.next`)
 * @returns {string[]}
 */
function polyfillUploadIgnorePatterns(distDir) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'build-manifest.json'), 'utf8'));
  } catch {
    return [];
  }
  const files = Array.isArray(manifest?.polyfillFiles) ? manifest.polyfillFiles : [];
  const base = distDir.replace(/\\/g, '/');
  return files
    .filter(file => typeof file === 'string' && file.endsWith('.js'))
    .map(file => `${base}/**/${path.posix.basename(file)}`);
}

module.exports = { polyfillUploadIgnorePatterns };
