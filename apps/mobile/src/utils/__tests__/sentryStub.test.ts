/**
 * jest.setup.js replaces @sentry/react-native with a stub (the real SDK keeps
 * Jest workers alive with an interval it starts on import). A stub that lacks
 * a name src/ uses turns that use into "is not a function" in every suite that
 * reaches it, or silently in none if no suite does. This reads every runtime
 * use of the SDK in src/ - calls, uncalled references, JSX members and named
 * imports, under any alias - and checks the stub provides it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as Sentry from '@sentry/react-native';
import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..');
const SDK = '@sentry/react-native';

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__') sourceFiles(full, out);
    } else if (/\.(?:tsx?|jsx?)$/u.test(entry) && !entry.includes('.test.')) {
      out.push(full);
    }
  }
  return out;
}

/** Names of the SDK this file uses at runtime (types are erased and skipped). */
function runtimeNames(file: string, source: string): string[] {
  const kind = /\.[jt]sx$/u.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const namespaces = new Set<string>();
  const names: string[] = [];

  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = statement.moduleSpecifier;
    if (!ts.isStringLiteral(from) || from.text !== SDK) continue;
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else if (bindings !== undefined) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
      }
    }
  }

  const visit = (node: ts.Node): void => {
    // `Sentry.x` in a value position: a call, a reference, a JSX tag. A type
    // (`Sentry.Event`) is a QualifiedName, not a property access.
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text)
    ) {
      names.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  if (namespaces.size > 0) visit(tree);
  return names;
}

function usedNames(): Set<string> {
  const names = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, 'utf8');
    if (!source.includes(SDK)) continue;
    for (const name of runtimeNames(file, source)) names.add(name);
  }
  return names;
}

it('runs every suite against the stub, not the real SDK', () => {
  expect(jest.isMockFunction(Sentry.init)).toBe(true);
  expect(jest.isMockFunction(Sentry.captureException)).toBe(true);
});

it('finds the uses it checks, so it cannot pass on an empty scan', () => {
  const names = usedNames();

  expect(names.has('captureException')).toBe(true);
  expect(names.has('init')).toBe(true);
});

it.each([
  ['an uncalled reference', `import * as S from '${SDK}';\np.catch(S.flush);`, 'flush'],
  ['a JSX member', `import * as S from '${SDK}';\nconst x = <S.ErrorBoundary />;`, 'ErrorBoundary'],
  ['a named import', `import { withScope } from '${SDK}';`, 'withScope'],
  ['an aliased named import', `import { captureEvent as send } from '${SDK}';`, 'captureEvent'],
])('sees %s', (_shape, source, name) => {
  expect(runtimeNames('file.tsx', source)).toContain(name);
});

it('skips types, which never reach runtime', () => {
  const source = `import type { Event } from '${SDK}';\nimport * as S from '${SDK}';\nlet e: S.Event;`;
  expect(runtimeNames('file.ts', source)).toEqual([]);
});

it('stubs every Sentry name src/ uses at runtime', () => {
  const stub = Sentry as unknown as Record<string, unknown>;
  const missing = [...usedNames()].filter(name => stub[name] === undefined);

  expect(missing).toEqual([]);
});
