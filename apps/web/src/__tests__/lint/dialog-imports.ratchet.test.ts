/**
 * @jest-environment node
 *
 * The web's `DialogContent` (`@/components/ui/dialog`) names the close button
 * in the page language; the shared one from `@foodwaste/ui` says "Close" in
 * English. A dialog that imports the shared one directly is English again for
 * a screen reader, and nothing else would notice: five admin dialogs did.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');
/** The wrapper itself is the one place that imports the shared component. */
const WRAPPER = 'components/ui/dialog.tsx';

const SHARED_DIALOG_CONTENT =
  /import\s*\{[^}]*\bDialogContent\b[^}]*\}\s*from\s*['"]@foodwaste\/ui['"]/u;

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

describe('every web dialog names its close button in the page language', () => {
  it('the scan finds what it looks for (it is not vacuous)', () => {
    expect(
      SHARED_DIALOG_CONTENT.test("import { Dialog, DialogContent } from '@foodwaste/ui';"),
    ).toBe(true);
    expect(SHARED_DIALOG_CONTENT.test("import { Button, Input } from '@foodwaste/ui';")).toBe(
      false,
    );
    expect(files.find(f => f.rel === WRAPPER)?.text).toMatch(SHARED_DIALOG_CONTENT);
  });

  it('no file but the wrapper takes DialogContent from @foodwaste/ui', () => {
    const offenders = files
      .filter(f => f.rel !== WRAPPER && SHARED_DIALOG_CONTENT.test(f.text))
      .map(f => f.rel);

    expect(offenders).toEqual([]);
  });
});
