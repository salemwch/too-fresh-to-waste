/**
 * Constants and enums are what the web and mobile clients import on their
 * own, for a list of tags or a status name. Anything those modules import
 * comes along into the client bundle, so none of them may reach zod: the web
 * reviews pages downloaded all of it (~122 KB) for two arrays that lived in
 * `review.schemas.ts` until 2026-10-27.
 *
 * This walks the real import graph from every file in `constants/` and
 * `enums/`, so a constant that imports a schema module which imports zod
 * fails here too, not only a direct `from 'zod'`. Imports are read from the
 * TypeScript syntax tree and resolved with TypeScript's own resolver under this
 * package's tsconfig: every form that loads a module counts (`from`, a bare
 * side-effect `import 'x'`, `import()`, `require()`, `import x = require()`),
 * and `.js` specifiers, `.tsx` files and the `paths` self-alias resolve the
 * way the compiler resolves them. A regex over the source missed the first
 * three and could not resolve the rest.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import * as ts from 'typescript';

const SRC = resolve(__dirname, '..', '..');
const ROOTS = ['constants', 'enums'];

function compilerOptions(): ts.CompilerOptions {
  const configPath = resolve(SRC, '..', 'tsconfig.json');
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: diagnostic => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  if (!parsed) throw new Error(`cannot read ${configPath}`);
  return parsed.options;
}

const OPTIONS = compilerOptions();

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === '__tests__') return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

const stringArgument = (call: ts.CallExpression): string | null => {
  const [first] = call.arguments;
  return first && ts.isStringLiteralLike(first) ? first.text : null;
};

/** Every module specifier in a file that loads code at run time. */
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const specifiers: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      // `import type` is erased at compile time and never reaches a bundle.
      if (!node.importClause?.isTypeOnly) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!node.isTypeOnly) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      if (!node.isTypeOnly) specifiers.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const specifier = isDynamicImport || isRequire ? stringArgument(node) : null;
      if (specifier) specifiers.push(specifier);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

/** Every package a file reaches through its own source, with the path that got there. */
function reachedPackages(entry: string): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  const seen = new Set<string>();
  const walk = (file: string, trail: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const next = [...trail, relative(SRC, file).replace(/\\/g, '/')];
    for (const specifier of runtimeSpecifiers(file)) {
      const { resolvedModule } = ts.resolveModuleName(specifier, file, OPTIONS, ts.sys);
      const isSource =
        resolvedModule &&
        !resolvedModule.isExternalLibraryImport &&
        !resolvedModule.resolvedFileName.endsWith('.d.ts');
      if (isSource) walk(resolve(resolvedModule.resolvedFileName), next);
      else if (specifier.startsWith('.')) {
        throw new Error(`cannot resolve ${specifier} from ${next[next.length - 1]}`);
      } else if (!packages.has(specifier)) packages.set(specifier, next);
    }
  };
  walk(resolve(entry), []);
  return packages;
}

const reachesZod = (file: string) =>
  [...reachedPackages(file)].filter(([pkg]) => pkg === 'zod' || pkg.startsWith('zod/'));

// index.native.ts is the whole package as the mobile app sees it (Metro has no
// tree shaking), so walking it covers every module the app bundles from here.
const ENTRIES = [...ROOTS.flatMap(root => filesIn(join(SRC, root))), join(SRC, 'index.native.ts')];

describe('plain-value modules stay free of the validation library', () => {
  it('finds the modules it is meant to guard', () => {
    expect(ENTRIES.map(file => relative(SRC, file).replace(/\\/g, '/'))).toEqual(
      expect.arrayContaining([
        'constants/review.constants.ts',
        'enums/index.ts',
        'index.native.ts',
      ]),
    );
  });

  it.each(ENTRIES.map(file => [relative(SRC, file).replace(/\\/g, '/'), file]))(
    '%s reaches no zod',
    (_name, file) => {
      expect(reachesZod(file).map(([pkg, trail]) => `${trail.join(' -> ')} -> ${pkg}`)).toEqual([]);
    },
  );
});

/** The walker itself, on throwaway modules: each way of loading zod is seen. */
describe('the import walk', () => {
  let dir: string;
  const write = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'no-zod-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['a named import', "import { z } from 'zod';\nexport const a = z;\n"],
    ['a side-effect import', "import 'zod';\n"],
    ['a namespace import', "import * as z from 'zod';\nexport const a = z;\n"],
    ['a re-export', "export { z } from 'zod';\n"],
    ['a dynamic import', "export const load = () => import('zod');\n"],
    ['require()', "export const z = require('zod');\n"],
    ['import = require()', "import z = require('zod');\nexport const a = z;\n"],
    ['a subpath', "import { z } from 'zod/v4';\nexport const a = z;\n"],
  ])('sees %s', (_form, body) => {
    expect(reachesZod(write('entry.ts', body))).not.toEqual([]);
  });

  it('follows a relative import written with a .js extension, to the .ts file', () => {
    write('schema.ts', "import { z } from 'zod';\nexport const s = z.string();\n");
    const entry = write('entry.ts', "export { s } from './schema.js';\n");

    expect(reachesZod(entry).map(([, trail]) => trail.length)).toEqual([2]);
  });

  it('follows a relative import into a .tsx file', () => {
    write('view.tsx', "import { z } from 'zod';\nexport const v = z;\n");
    const entry = write('entry.ts', "import { v } from './view';\nexport const a = v;\n");

    expect(reachesZod(entry)).not.toEqual([]);
  });

  it('ignores imports that are only types, which never reach a bundle', () => {
    const entry = write(
      'entry.ts',
      "import type { z } from 'zod';\nexport type { ZodType } from 'zod';\nexport type A = z.infer<never>;\n",
    );

    expect(reachesZod(entry)).toEqual([]);
  });

  it('fails loudly on a relative import it cannot resolve, rather than skip it', () => {
    const entry = write('entry.ts', "import { gone } from './missing';\nexport const a = gone;\n");

    expect(() => reachedPackages(entry)).toThrow(/cannot resolve \.\/missing/);
  });
});
