/**
 * @jest-environment node
 *
 * A failed request shows the server's own reason and its reference (owner,
 * 2026-12-02). The API answers `{ code, message, errorId }`; one hook turns
 * that into what a page shows (`useFailureCopy`, over `lib/server-message.ts`),
 * so every page says the same thing the same way and none forgets the
 * reference.
 *
 * Before this ratchet, three files read `response.data.message` inline (one
 * fell back to "Validation error" for an array), and a fourth kept its own
 * `serverMessage`. This fails for a new file that reads the answer itself
 * again, unless it is listed below with the reason it must.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** The two files that are the reader. */
const READERS = new Set(['lib/server-message.ts', 'lib/use-failure-copy.ts']);

/**
 * Files that read the answer's body themselves, with the reason. None of
 * them shows the message on its own: each maps a code to a place or to copy
 * of its own, or reads field names only.
 */
const ALLOWED = new Map<string, string>([
  // The session's fate from the 401's code (refresh, or sign out); nothing shown.
  ['lib/api-client.ts', 'session classification by code'],
  ['components/providers/auth-provider.tsx', 'session classification by code'],
  // Sign-in keeps its own words for codes that must not tell an account exists.
  ['lib/login-error.ts', 'sign-in code-to-copy mapping (enumeration-sensitive)'],
  // Code decides restart / field / form, and a 5xx's raw text is never shown.
  ['components/auth/mfa-code-form.tsx', 'two-step code routing and 5xx gate'],
  ['app/[locale]/(admin)/admin/drivers/create-driver-failure.ts', 'code-to-field mapping'],
  ['components/merchant-signup/signup-failure.ts', 'code-to-step mapping'],
  // Field names from a 400 only, to mark the inputs.
  ['lib/enterprise-inquiry.ts', 'fieldErrors only (plain fetch)'],
  ['lib/notification-engine.ts', 'fieldErrors only'],
  [
    'app/[locale]/(marketing)/careers/_components/ApplicationForm.tsx',
    'fieldErrors only (plain fetch)',
  ],
]);

/** `import { …serverMessage… }` or `import { …readApiError… }`, from anywhere. */
const IMPORTS_READER =
  /import\s*(?:type\s*)?\{[^}]*\b(?:serverMessage|readApiError)\b[^}]*\}\s*from/u;
/** `response.data.message` in any optional-chaining spelling. */
const READS_MESSAGE = /response\??\.data\??\.message\b/u;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== 'node_modules') sourceFiles(full, out);
    } else if (/\.tsx?$/u.test(entry) && !/\.(test|spec|d)\.tsx?$/u.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = sourceFiles(SRC).map(file => ({
  rel: relative(SRC, file).replace(/\\/gu, '/'),
  text: readFileSync(file, 'utf8'),
}));

const readsTheAnswer = (text: string) => IMPORTS_READER.test(text) || READS_MESSAGE.test(text);

describe('a failed request is read in one place', () => {
  it('finds the readers (the scan itself works)', () => {
    const found = files.filter(f => readsTheAnswer(f.text)).map(f => f.rel);
    expect(found).toEqual(expect.arrayContaining([...READERS, ...ALLOWED.keys()]));
  });

  it('no other file reads the message itself: it uses useFailureCopy', () => {
    const offenders = files
      .filter(f => !READERS.has(f.rel) && !ALLOWED.has(f.rel))
      .filter(f => readsTheAnswer(f.text))
      .map(f => f.rel);

    expect(offenders).toEqual([]);
  });

  it('every allowed file still exists and still reads it (a stale entry is removed)', () => {
    const stale = [...ALLOWED.keys()].filter(rel => {
      const file = files.find(f => f.rel === rel);
      return file === undefined || !readsTheAnswer(file.text);
    });

    expect(stale).toEqual([]);
  });

  it('useFailureCopy shows the reference beside the message', () => {
    const hook = files.find(f => f.rel === 'lib/use-failure-copy.ts');
    expect(hook?.text).toContain('serverReference(error)');
    expect(hook?.text).toContain("t('errorReference'");
  });
});
