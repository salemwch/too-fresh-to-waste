/**
 * @jest-environment node
 */

/**
 * Next inlines every `NEXT_PUBLIC_*` value into the client bundle at build
 * time, so a value that changes must change Turborepo's cache key for the
 * build, or `turbo run build` replays a bundle built with the old value
 * (https://turborepo.com/docs/crafting-your-repository/using-environment-variables).
 * The key is the `env` list of the build task in turbo.json; nothing compared
 * it with what the web app reads until this test.
 * A name read by new code must be added to turbo.json.
 */
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.join(__dirname, '..', '..');
const TURBO = path.join(WEB, '..', '..', 'turbo.json');

/** `NEXT_PUBLIC_FOO` is the example in app-store-links.ts's comment, not a read. */
const NOT_A_READ = new Set(['NEXT_PUBLIC_FOO']);

const READ = /process\.env(?:\.|\[['"])(NEXT_PUBLIC_[A-Z0-9_]+)/g;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

const files = [
  ...sourceFiles(path.join(WEB, 'src')),
  path.join(WEB, 'next.config.js'),
  path.join(WEB, 'content-security-policy.js'),
];
const readNames = new Set(
  files.flatMap(file =>
    [...fs.readFileSync(file, 'utf8').matchAll(READ)].map(match => match[1] as string),
  ),
);
const turbo = JSON.parse(fs.readFileSync(TURBO, 'utf8')) as {
  tasks: { build: { env: string[] } };
};
const keyed = new Set(turbo.tasks.build.env);

describe("turbo.json's build env", () => {
  it('finds the reads it is checking', () => {
    // Guards the scan itself: an empty set would make the next case pass.
    expect(readNames.size).toBeGreaterThan(10);
    expect(readNames.has('NEXT_PUBLIC_API_URL')).toBe(true);
  });

  it('keys the build on every NEXT_PUBLIC_ value the web app reads', () => {
    const missing = [...readNames].filter(name => !keyed.has(name) && !NOT_A_READ.has(name));
    expect(missing).toEqual([]);
  });

  it('keys it on the browser-alerts config and Sign In With Google', () => {
    for (const name of [
      'NEXT_PUBLIC_FIREBASE_API_KEY',
      'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
      'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
      'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
      'NEXT_PUBLIC_FIREBASE_APP_ID',
      'NEXT_PUBLIC_FIREBASE_VAPID_KEY',
      'NEXT_PUBLIC_GOOGLE_CLIENT_ID',
    ]) {
      expect(keyed.has(name)).toBe(true);
    }
  });
});
