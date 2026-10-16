/**
 * Files the Sentry source-map upload must skip because Next.js ships them with
 * no source map.
 *
 * Next serves a prebuilt, minified `polyfill-nomodule` bundle (core-js and a
 * fetch polyfill) to browsers without ES modules. It has no source map, and
 * every Vercel build warned:
 *
 *   could not determine a source map reference (Could not auto-detect
 *   referenced sourcemap for ~/0c0hxoamwjsbw.js)
 *
 * Sentry means to skip it, with `${distDir}/static/chunks/polyfills-*`, and that
 * never works here, for two reasons (both still true in @sentry/nextjs 10.76.2
 * and 11.8.0):
 *
 * - Turbopack names the file by content hash, not `polyfills-*`.
 * - With Turbopack the upload runs in direct mode (`prepareArtifacts: false`),
 *   which hands `ignore` to `sentry-cli --ignore`. sentry-cli matches those
 *   patterns gitignore-style, relative to the folder it walks, so an absolute
 *   path matches nothing. Checked with `sentry-cli sourcemaps inject --dry-run`:
 *   `C:/…/.next/**\/<name>` and `C:/…/.next/static/chunks/<name>` both leave
 *   the file in; `**\/<name>` removes it.
 *
 * So the pattern is the bare name at any depth. The name is a content hash, so
 * it matches no other file, and it also covers Vercel serving the file from
 * `static/immutable/chunks/`. The name is known only once Next has compiled, so
 * it is read from the build manifest's `polyfillFiles` in
 * `compiler.runAfterProductionCompile`, which Sentry runs before its upload,
 * with the same options object.
 *
 * Kept out of next.config.js so it can be unit tested
 * (src/__tests__/security/sentry-source-map-ignore.test.ts).
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * `sentry-cli --ignore` patterns for the polyfill files of one build.
 *
 * Returns [] when there is no manifest or it has no polyfill list: a missing
 * entry must never fail the build, only leave the warning.
 *
 * @param {string} distDir path of the Next build output (`.next`)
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
  return files
    .filter(file => typeof file === 'string' && file.endsWith('.js'))
    .map(file => `**/${path.posix.basename(file)}`);
}

module.exports = { polyfillUploadIgnorePatterns };
