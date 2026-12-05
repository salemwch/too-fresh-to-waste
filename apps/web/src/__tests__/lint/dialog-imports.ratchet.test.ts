/**
 * @jest-environment node
 *
 * The web's `DialogContent` (`@/components/ui/dialog`) and `SheetContent`
 * (`@/components/ui/sheet`) name the close button in the page language; the
 * shared ones from `@foodwaste/ui` say "Close" in English. A dialog or sheet
 * that imports the shared one directly is English again for a screen reader,
 * and nothing else would notice: five admin dialogs and seventeen sheets did.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** Each shared content component, and the one wrapper allowed to import it. */
const WRAPPED = [
  { name: 'DialogContent', wrapper: 'components/ui/dialog.tsx' },
  { name: 'SheetContent', wrapper: 'components/ui/sheet.tsx' },
] as const;

const importsShared = (name: string, text: string) =>
  new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]@foodwaste/ui['"]`, 'u').test(
    text,
  );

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

describe.each(WRAPPED)(
  'every web $name names its close button in the page language',
  ({ name, wrapper }) => {
    it('the scan finds what it looks for (it is not vacuous)', () => {
      expect(importsShared(name, `import {\n  Badge,\n  ${name},\n} from '@foodwaste/ui';`)).toBe(
        true,
      );
      expect(importsShared(name, "import { Button, Input } from '@foodwaste/ui';")).toBe(false);
      expect(importsShared(name, files.find(f => f.rel === wrapper)?.text ?? '')).toBe(true);
    });

    it(`no file but ${wrapper} takes it from @foodwaste/ui`, () => {
      const offenders = files
        .filter(f => f.rel !== wrapper && importsShared(name, f.text))
        .map(f => f.rel);

      expect(offenders).toEqual([]);
    });
  },
);
