/**
 * Every MongoDB date-part or date-format operator in src/ names its timezone.
 *
 * `$dateToString`, `$dateTrunc`, `$hour`, `$month` and the rest count in UTC
 * unless given a `timezone`. Business days, hours and months are Tunis ones
 * (Africa/Tunis, UTC+1), so a missing timezone draws everything between 00:00
 * and 01:00 in Tunis on the previous day, hour or month. Only Twilio SMS usage
 * is counted on UTC days, and it does so with an explicit `timezone: 'UTC'`
 * when it needs one, which this check accepts.
 *
 * Accepted: the operator's argument is an object literal with a `timezone`
 * property (or shorthand), or an identifier whose `const` initializer in the
 * same file is such an object literal. Rejected: the shorthand form
 * (`$hour: '$createdAt'`) and an object without `timezone`.
 *
 * Matched on the parsed source, so comments and strings never count. Sibling
 * of server-zone-calendar.spec.ts, which covers the JavaScript side.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..', '..');

const OPERATORS = new Set([
  '$dateToString',
  '$dateTrunc',
  '$dateToParts',
  '$year',
  '$isoWeekYear',
  '$month',
  '$week',
  '$isoWeek',
  '$dayOfYear',
  '$dayOfMonth',
  '$dayOfWeek',
  '$isoDayOfWeek',
  '$hour',
]);

/**
 * file -> how many operators it may keep without a timezone, and why. A
 * count, not a blanket exemption, so a second site in the same file fails.
 */
const ALLOWED: Record<string, { count: number; why: string }> = {};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== 'node_modules') {
        sourceFiles(full, out);
      }
      continue;
    }
    if (entry.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return null;
}

function hasTimezone(obj: ts.ObjectLiteralExpression): boolean {
  return obj.properties.some(
    p =>
      (ts.isPropertyAssignment(p) && propertyName(p.name) === 'timezone') ||
      (ts.isShorthandPropertyAssignment(p) && p.name.text === 'timezone'),
  );
}

/** Object-literal `const` initializers in the file, by name. */
function constObjects(sf: ts.SourceFile): Map<string, ts.ObjectLiteralExpression[]> {
  const found = new Map<string, ts.ObjectLiteralExpression[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer) &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      const list = found.get(node.name.text) ?? [];
      list.push(node.initializer);
      found.set(node.name.text, list);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** The operators in `code` that count in UTC by default, as `$op@line`. */
function untimed(code: string, fileName = 'x.ts'): string[] {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const consts = constObjects(sf);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name);
      if (name !== null && OPERATORS.has(name)) {
        const arg = node.initializer;
        const timed =
          (ts.isObjectLiteralExpression(arg) && hasTimezone(arg)) ||
          (ts.isIdentifier(arg) && (consts.get(arg.text) ?? []).some(hasTimezone));
        if (!timed) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          out.push(`${name}@${line + 1}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function violations(): string[] {
  const out: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const name = relative(SRC, file).split(sep).join('/');
    const found = untimed(readFileSync(file, 'utf8'), file);
    if (found.length > (ALLOWED[name]?.count ?? 0)) {
      out.push(`${name}: ${found.join(', ')}`);
    }
  }
  return out;
}

describe('MongoDB date operators always name their timezone', () => {
  it('scans the backend, so the check cannot pass vacuously', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(200);
  });

  it('finds no date operator counting in UTC by default', () => {
    expect(violations()).toEqual([]);
  });

  it('keeps every allowance in use, so a fixed site loses its exemption', () => {
    for (const [name, { count }] of Object.entries(ALLOWED)) {
      const found = untimed(readFileSync(join(SRC, name), 'utf8'), name);
      expect({ name, count: found.length }).toEqual({ name, count });
    }
  });

  it('detects the shapes it claims to, and nothing else (self-test)', () => {
    expect(untimed("({ $hour: '$createdAt' });")).toEqual(['$hour@1']);
    expect(untimed("({ $dateToString: { format: '%Y', date: '$createdAt' } });")).toEqual([
      '$dateToString@1',
    ]);
    expect(untimed("({ '$month': { date: '$createdAt' } });")).toEqual(['$month@1']);
    expect(untimed("const at = { date: '$d' }; ({ $year: at });")).toEqual(['$year@1']);
    expect(untimed("let at = { date: '$d', timezone: 'Africa/Tunis' }; ({ $year: at });")).toEqual([
      '$year@1',
    ]);

    expect(untimed("({ $hour: { date: '$createdAt', timezone: TZ } });")).toEqual([]);
    expect(untimed("({ $dateToString: { format: '%Y', date: '$d', timezone } });")).toEqual([]);
    expect(untimed("({ $dateTrunc: { date: '$d', unit: 'day', timezone: 'UTC' } });")).toEqual([]);
    expect(untimed("const at = { date: '$d', timezone: TZ }; ({ $year: at });")).toEqual([]);
    expect(untimed("// { $hour: '$createdAt' }\nconst s = '{ $hour: x }';")).toEqual([]);
    expect(untimed("({ $sum: '$createdAt', hour: '$h' });")).toEqual([]);
  });
});
