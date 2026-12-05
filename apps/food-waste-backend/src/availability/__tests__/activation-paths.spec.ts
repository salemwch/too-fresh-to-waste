/**
 * Every write that makes a shop ACTIVE gives it its default Surprise Bag
 * (`ensureDefaultBagListing`, `.claude/work/merchant-daily-availability.md` T5).
 *
 * Scans `src/` (specs left out) for each write of `EstablishmentStatus.ACTIVE`:
 * an assignment to a `.status`, or a `status:` inside a `$set` or in the
 * update or insert argument of a write call. Each must sit in a function
 * listed below, and each listed function must call `ensureDefaultBagListing`.
 * A new writer fails here until it is listed and calls it; a listed one
 * that no longer writes fails too, so the list stays true.
 *
 * What it cannot see: a status that is not the literal (a request's value
 * written as is). The two that exist are listed by hand in `DYNAMIC_WRITERS`
 * and held to the same call; the behaviour of all six is
 * `default-bag-listing.integration.spec.ts` (real MongoDB, HTTP).
 */
import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..');

/** Functions that write the literal `EstablishmentStatus.ACTIVE` (file#function). */
const LITERAL_WRITERS = [
  'admin/services/establishment-management.service.ts#approveEstablishment',
  'admin/services/establishment-management.service.ts#reactivateOne',
  'admin/services/establishment-management.service.ts#extendTrial',
  'admin/services/establishment-management.service.ts#markAsPaid',
] as const;

/** Functions that write a status taken from the request, ACTIVE included. */
const DYNAMIC_WRITERS = [
  'admin/services/establishment-management.service.ts#updateEstablishmentStatus',
  'establishments/establishments.service.ts#update',
] as const;

const UPDATE_CALLS = new Set([
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'bulkWrite',
]);
const INSERT_CALLS = new Set(['create', 'insertOne', 'insertMany']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

const keyOf = (file: string, fn: string): string =>
  `${relative(SRC, file).split(sep).join('/')}#${fn}`;

/** The named function, method or arrow-function variable around `node`. */
function enclosingFunction(node: ts.Node): ts.Node & { name?: ts.Node } {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if ((ts.isMethodDeclaration(current) || ts.isFunctionDeclaration(current)) && current.name) {
      return current;
    }
    if (
      ts.isVariableDeclaration(current) &&
      current.initializer &&
      ts.isArrowFunction(current.initializer)
    ) {
      return current;
    }
    current = current.parent;
  }
  return node.getSourceFile();
}

function functionName(fn: ts.Node & { name?: ts.Node }, file: ts.SourceFile): string {
  return fn.name ? fn.name.getText(file) : '<module>';
}

/** The method name a call's callee ends with: `x.y.updateOne(...)` gives `updateOne`. */
function calledMethod(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
}

/** Whether `status: EstablishmentStatus.ACTIVE` (the property) is part of a write. */
function propertyWrites(property: ts.PropertyAssignment): boolean {
  let node: ts.Node = property;
  while (node.parent) {
    const parent: ts.Node = node.parent;
    if (ts.isPropertyAssignment(parent)) {
      const name = parent.name.getText();
      if (name === '$set' || name === '$setOnInsert') {
        return true;
      }
    }
    if (ts.isCallExpression(parent)) {
      const method = calledMethod(parent);
      const index = parent.arguments.indexOf(node as ts.Expression);
      if (method && index >= 0) {
        return (UPDATE_CALLS.has(method) && index >= 1) || INSERT_CALLS.has(method);
      }
      return false;
    }
    if (
      !ts.isObjectLiteralExpression(parent) &&
      !ts.isPropertyAssignment(parent) &&
      !ts.isArrayLiteralExpression(parent) &&
      !ts.isSpreadAssignment(parent) &&
      !ts.isParenthesizedExpression(parent) &&
      !ts.isAsExpression(parent)
    ) {
      return false;
    }
    node = parent;
  }
  return false;
}

/** Whether this occurrence of `EstablishmentStatus.ACTIVE` writes it. */
function writes(node: ts.PropertyAccessExpression): boolean {
  const parent = node.parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === node
  ) {
    return ts.isPropertyAccessExpression(parent.left) && parent.left.name.text === 'status';
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
    return parent.name.getText() === 'status' && propertyWrites(parent);
  }
  return false;
}

interface Found {
  key: string;
  body: string;
}

function activeWriters(): Found[] {
  const found: Found[] = [];
  for (const path of sourceFiles(SRC)) {
    const text = readFileSync(path, 'utf8');
    if (!text.includes('EstablishmentStatus.ACTIVE')) {
      continue;
    }
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(node) &&
        node.getText(file) === 'EstablishmentStatus.ACTIVE' &&
        writes(node)
      ) {
        const fn = enclosingFunction(node);
        found.push({ key: keyOf(path, functionName(fn, file)), body: fn.getText(file) });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** The text of `file#fn`, for the writers the scan cannot see. */
function functionBody(key: string): string | undefined {
  const [path, name] = key.split('#') as [string, string];
  const file = ts.createSourceFile(
    path,
    readFileSync(join(SRC, path), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  let body: string | undefined;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) &&
      node.name?.getText(file) === name
    ) {
      body = node.getText(file);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return body;
}

describe('every write that makes a shop ACTIVE gives it its default bag', () => {
  const found = activeWriters();

  it('finds every literal writer of EstablishmentStatus.ACTIVE, and only the listed ones', () => {
    expect([...new Set(found.map(f => f.key))].sort()).toEqual([...LITERAL_WRITERS].sort());
  });

  it.each(found.map(f => [f.key, f.body] as const))(
    '%s calls ensureDefaultBagListing',
    (_key, body) => {
      expect(body).toMatch(/\.ensureDefaultBagListing(Safely)?\(/);
    },
  );

  it.each(DYNAMIC_WRITERS.map(key => [key] as const))(
    '%s (a status from the request) calls ensureDefaultBagListing',
    key => {
      const body = functionBody(key);
      expect(body).toBeDefined();
      expect(body).toMatch(/\.ensureDefaultBagListing(Safely)?\(/);
    },
  );

  describe('what counts as a write', () => {
    const occurrences = (code: string): boolean[] => {
      const file = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
      const result: boolean[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isPropertyAccessExpression(node) &&
          node.getText(file) === 'EstablishmentStatus.ACTIVE'
        ) {
          result.push(writes(node));
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
      return result;
    };

    it.each([
      ['an assignment to .status', 'shop.status = EstablishmentStatus.ACTIVE;', [true]],
      ['a $set', 'm.updateOne({ _id }, { $set: { status: EstablishmentStatus.ACTIVE } });', [true]],
      [
        'an update document',
        'm.findByIdAndUpdate(id, { status: EstablishmentStatus.ACTIVE });',
        [true],
      ],
      ['an insert', 'm.create({ name, status: EstablishmentStatus.ACTIVE });', [true]],
      ['an insertOne', 'c.insertOne({ status: EstablishmentStatus.ACTIVE } as never);', [true]],
      [
        'a filter',
        'm.updateOne({ status: EstablishmentStatus.ACTIVE }, { $set: { a: 1 } });',
        [false],
      ],
      ['a find', 'm.find({ status: EstablishmentStatus.ACTIVE });', [false]],
      ['a comparison', 'if (s.status === EstablishmentStatus.ACTIVE) {}', [false]],
      ['a plain object', 'const dto = { status: EstablishmentStatus.ACTIVE };', [false]],
      ['another field', 'shop.previous = EstablishmentStatus.ACTIVE;', [false]],
      ['another key', 'm.create({ previous: EstablishmentStatus.ACTIVE });', [false]],
      ['a function argument', 'audit({ status: EstablishmentStatus.ACTIVE });', [false]],
    ])('%s', (_label, code, expected) => {
      expect(occurrences(code)).toEqual(expected);
    });
  });
});
