/**
 * Constants and enums are what the web and mobile clients import on their
 * own, for a list of tags or a status name. Anything those modules import
 * comes along into the client bundle, so none of them may reach zod: the web
 * reviews pages downloaded all of it (~122 KB) for two arrays that lived in
 * `review.schemas.ts` until 2026-10-27.
 *
 * This walks the real relative-import graph from every file in `constants/`
 * and `enums/`, so a constant that imports a schema module which imports zod
 * fails here too, not only a direct `from 'zod'`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const SRC = resolve(__dirname, '..', '..');
const ROOTS = ['constants', 'enums'];
const IMPORT =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === '__tests__') return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(full);
    return /\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

function resolveRelative(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  const candidates = [`${base}.ts`, join(base, 'index.ts')];
  const found = candidates.find(existsSync);
  if (!found) throw new Error(`cannot resolve ${specifier} from ${relative(SRC, from)}`);
  return found;
}

/** Every package a file reaches, following relative imports, with the path that got there. */
function reachedPackages(entry: string): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  const seen = new Set<string>();
  const walk = (file: string, trail: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2] ?? '';
      // `import type` is erased at compile time and never reaches a bundle.
      if (/^(?:import|export)\s+type\s/.test(match[0])) continue;
      const next = [...trail, relative(SRC, file).replace(/\\/g, '/')];
      if (specifier.startsWith('.')) walk(resolveRelative(file, specifier), next);
      else if (!packages.has(specifier)) packages.set(specifier, next);
    }
  };
  walk(entry, []);
  return packages;
}

const ENTRIES = ROOTS.flatMap(root => filesIn(join(SRC, root)));

describe('plain-value modules stay free of the validation library', () => {
  it('finds the modules it is meant to guard', () => {
    expect(ENTRIES.map(file => relative(SRC, file).replace(/\\/g, '/'))).toEqual(
      expect.arrayContaining(['constants/review.constants.ts', 'enums/index.ts']),
    );
  });

  it.each(ENTRIES.map(file => [relative(SRC, file).replace(/\\/g, '/'), file]))(
    '%s reaches no zod',
    (_name, file) => {
      const zod = [...reachedPackages(file)].filter(
        ([pkg]) => pkg === 'zod' || pkg.startsWith('zod/'),
      );
      expect(zod.map(([pkg, trail]) => `${trail.join(' -> ')} -> ${pkg}`)).toEqual([]);
    },
  );
});
