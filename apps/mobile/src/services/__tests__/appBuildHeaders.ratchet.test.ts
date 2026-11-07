import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Every request to the API says which build sent it (`APP_BUILD_HEADERS`).
 *
 * apiClient sends them for everything that goes through it. Code that calls
 * bare axios has to send them itself, and the API holds a request without a
 * build number to the oldest build: once a minimum is set, a bare-axios call
 * that forgets them is refused with 426 from a current build. Until
 * 2026-11-07 four files each wrote their own `X-App-Version`, all from the
 * `.env` value "1.0.0". This fails for a new bare-axios file that forgets, or
 * for one that writes its own version header again.
 */

const SRC = join(__dirname, '../..');

/** Bare-axios files that may skip the headers, with the reason. */
const PUBLIC_UNGUARDED = new Set([
  // GET /config/features and /config/app-version: public, not held to the
  // minimum, and read before anything else so a refused build learns it must
  // update.
  'hooks/useFeatureFlags.ts',
  'features/app-update/useAppUpdate.ts',
]);

/** `axios(`, `axios.get(` and the typed `axios.get<T>(`. */
const BARE_AXIOS_REQUEST = /\baxios(?:\.(?:get|post|put|patch|delete|request))?(?:<[^()]*>)?\(/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== 'node_modules') sourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.(test|spec|d)\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = sourceFiles(SRC).map(file => ({
  rel: relative(SRC, file).replace(/\\/g, '/'),
  text: readFileSync(file, 'utf8'),
}));

describe('build headers on requests to the API', () => {
  const bare = files.filter(({ text }) => BARE_AXIOS_REQUEST.test(text));

  it('finds the bare-axios files (the scan itself works)', () => {
    expect(bare.map(f => f.rel)).toEqual(
      expect.arrayContaining(['features/auth/services/authService.ts', ...PUBLIC_UNGUARDED]),
    );
  });

  it('every bare-axios file sends APP_BUILD_HEADERS, or is listed with a reason', () => {
    const missing = bare
      .filter(f => !PUBLIC_UNGUARDED.has(f.rel))
      .filter(f => !f.text.includes('...APP_BUILD_HEADERS'))
      .map(f => f.rel);

    expect(missing).toEqual([]);
  });

  it('apiClient sends them on every request', () => {
    const client = files.find(f => f.rel === 'services/apiClient.ts');
    expect(client?.text).toContain('...APP_BUILD_HEADERS');
  });

  it('nothing but AppBuild writes a version or build header itself', () => {
    const writers = files
      .filter(f => f.rel !== 'native/AppBuild.ts')
      .filter(f => /'X-App-(?:Version|Build|OS)'\s*:/u.test(f.text))
      .map(f => f.rel);

    expect(writers).toEqual([]);
  });
});
