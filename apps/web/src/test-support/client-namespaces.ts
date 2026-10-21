/**
 * Which translation namespaces a route's client components read.
 *
 * Starting from a page or layout file, follows imports through the source
 * (the `@/` alias and relative paths), marks every module at or below a
 * `'use client'` boundary as client code, and collects the namespaces of the
 * `useTranslations('...')` calls in those modules. Server modules are walked
 * too, to find the boundaries, but their own calls read messages on the
 * server and need nothing from a NextIntlClientProvider.
 *
 * Barrels are followed by name: `import { Footer } from '@/components/layout'`
 * reaches the module exporting Footer, not every module the barrel lists.
 * Anything it cannot resolve to a file under src/ is a package and ignored.
 *
 * Used by src/__tests__/i18n/marketing-messages.test.ts to prove that each
 * marketing route's provider carries exactly what its client code reads.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const SRC = resolve(__dirname, '..');
const EXTENSIONS = ['.tsx', '.ts', '/index.tsx', '/index.ts'];

type Names = Set<string> | 'all';

interface ParsedModule {
  isClient: boolean;
  namespaces: string[];
  /** Plain imports: specifier -> the names taken from it. */
  imports: Array<{ specifier: string; names: Names }>;
  /** Re-exports: exported name -> where it comes from (and under which name there). */
  reexports: Array<{ specifier: string; exported: string; local: string }>;
  /** `export * from '...'`. */
  starExports: string[];
  /** Whether the module has code of its own besides re-exports. */
  hasOwnCode: boolean;
}

const cache = new Map<string, ParsedModule>();

function resolveSpecifier(specifier: string, fromFile: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = join(SRC, specifier.slice(2));
  else if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
  else return null;

  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const extension of EXTENSIONS) {
    const candidate = base + extension;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

function parseNames(clause: string): Names {
  const braces = clause.match(/\{([\s\S]*)\}/);
  // A default or namespace import uses the module itself.
  if (!braces || /^\s*[\w$]+\s*,|\*\s+as\s+/.test(clause)) return 'all';
  const names = new Set<string>();
  for (const part of braces[1]?.split(',') ?? []) {
    const name = part
      .trim()
      .replace(/^type\s+/, '')
      .split(/\s+as\s+/)[0]
      ?.trim();
    if (name) names.add(name);
  }
  return names;
}

function parse(file: string): ParsedModule {
  const cached = cache.get(file);
  if (cached) return cached;

  const raw = readFileSync(file, 'utf8');
  const source = stripComments(raw);
  const parsed: ParsedModule = {
    isClient: /^\s*['"]use client['"]/.test(raw),
    namespaces: [...source.matchAll(/useTranslations\(\s*['"]([^'"]+)['"]/g)].map(
      match => match[1]?.split('.')[0] ?? '',
    ),
    imports: [],
    reexports: [],
    starExports: [],
    hasOwnCode: true,
  };

  for (const match of source.matchAll(/import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
    if (match[1]) continue; // `import type` carries no code
    parsed.imports.push({ specifier: match[3] ?? '', names: parseNames(match[2] ?? '') });
  }
  for (const match of source.matchAll(/import\s+['"]([^'"]+)['"]/g)) {
    parsed.imports.push({ specifier: match[1] ?? '', names: 'all' });
  }
  for (const match of source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    parsed.imports.push({ specifier: match[1] ?? '', names: 'all' });
  }
  for (const match of source.matchAll(
    /export\s+(type\s+)?\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]/g,
  )) {
    if (match[1]) continue;
    for (const part of match[2]?.split(',') ?? []) {
      const cleaned = part.trim().replace(/^type\s+/, '');
      if (!cleaned) continue;
      const [local, exported] = cleaned.split(/\s+as\s+/).map(s => s.trim());
      if (local)
        parsed.reexports.push({ specifier: match[3] ?? '', local, exported: exported ?? local });
    }
  }
  for (const match of source.matchAll(/export\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
    parsed.starExports.push(match[1] ?? '');
  }

  const withoutReexports = source
    .replace(/export\s+(type\s+)?\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];?/g, '')
    .replace(/export\s+\*\s+from\s+['"][^'"]+['"];?/g, '')
    .replace(/import[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .trim();
  parsed.hasOwnCode = withoutReexports.length > 0;

  cache.set(file, parsed);
  return parsed;
}

/** The namespaces client code reachable from `entry` reads, sorted. */
export function clientNamespacesOf(entry: string): string[] {
  const found = new Set<string>();
  const visited = new Set<string>();

  const visit = (file: string, names: Names, inClient: boolean) => {
    const parsed = parse(file);
    const client = inClient || parsed.isClient;
    const key = `${file}|${client}|${names === 'all' ? '*' : [...names].sort().join(',')}`;
    if (visited.has(key)) return;
    visited.add(key);

    // Re-exports: follow only the names asked for (all of them for 'all').
    for (const reexport of parsed.reexports) {
      if (names !== 'all' && !names.has(reexport.exported)) continue;
      const target = resolveSpecifier(reexport.specifier, file);
      if (target)
        visit(target, reexport.local === 'default' ? 'all' : new Set([reexport.local]), client);
    }
    for (const specifier of parsed.starExports) {
      const target = resolveSpecifier(specifier, file);
      if (target) visit(target, names, client);
    }
    if (!parsed.hasOwnCode) return;

    if (client) for (const namespace of parsed.namespaces) found.add(namespace);
    for (const { specifier, names: imported } of parsed.imports) {
      const target = resolveSpecifier(specifier, file);
      if (target) visit(target, imported, client);
    }
  };

  visit(resolve(entry), 'all', false);
  return [...found].sort();
}
