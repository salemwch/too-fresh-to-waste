/**
 * No hand-set typography outside the tokens.
 *
 * A font, size, weight or line height is decided once, in `typography.ts`, and
 * a screen takes it by role through the `Text` atom (DESIGN.md §3.4). Every one
 * set by hand is a card that can drift from the others, and a `fontWeight`
 * beside a bundled face is drawn as a fake or system bold on Android.
 *
 * Started 2026-10-28 as a ratchet at 268 sizes, 300 weights, 4 families and 99
 * line heights; the migration took every one to zero, so it is now a gate.
 * The `Text` atom has no `size` or `lineHeight` prop, so the compiler covers
 * the other way in.
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, sep } from 'path';

const SRC = join(__dirname, '..', '..', '..');

/** The one file allowed to decide typography. */
const TOKEN_FILE = join('design-system', 'tokens', 'typography.ts');

const PATTERNS = {
  /** `fontSize: 14` */
  size: /fontSize:\s*\d/u,
  /** Any `fontWeight:`; a weight is a face, chosen by role or `weight`. */
  weight: /fontWeight:/u,
  /** `fontFamily: 'X'`; a face name outside the tokens. */
  family: /fontFamily:\s*['"]/u,
  /** `lineHeight: 20` */
  lineHeight: /lineHeight:\s*\d/u,
} as const;

const isSource = (file: string): boolean =>
  (file.endsWith('.ts') || file.endsWith('.tsx')) && !file.endsWith('.d.ts');

const isExempt = (relativePath: string): boolean =>
  relativePath.includes(`__tests__${sep}`) ||
  relativePath.includes('.test.') ||
  relativePath.endsWith(TOKEN_FILE);

/** `path:line  text` for every line that sets typography by hand. */
function scan(dir: string, offenders: string[], files: string[], base = ''): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const relative = join(base, entry);
    if (statSync(full).isDirectory()) {
      scan(full, offenders, files, relative);
      continue;
    }
    if (!isSource(entry) || isExempt(relative)) continue;
    files.push(relative);
    readFileSync(full, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (Object.values(PATTERNS).some(pattern => pattern.test(line))) {
          offenders.push(`${relative}:${index + 1}  ${line.trim()}`);
        }
      });
  }
}

describe('hand-set typography', () => {
  const offenders: string[] = [];
  const files: string[] = [];
  scan(SRC, offenders, files);

  it('sets no font size, weight, family or line height outside the tokens', () => {
    // Use a role: <Text variant='cardTitle'>, or spread one where the atom
    // cannot go (a TextInput, a navigation header).
    expect(offenders).toEqual([]);
  });

  it('finds source files to measure, so a broken walk cannot pass', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('exempts the token file, the one place typography is decided', () => {
    expect(files.some(file => file.endsWith(TOKEN_FILE))).toBe(false);
  });

  it.each([
    ['size', 'fontSize: 14,'],
    ['weight', "fontWeight: '600',"],
    ['family', "fontFamily: 'Inter-Bold',"],
    ['lineHeight', 'lineHeight: 20,'],
  ] as const)('recognises a hand-set %s', (name, line) => {
    expect(PATTERNS[name].test(line)).toBe(true);
  });
});
