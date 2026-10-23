/**
 * Numbers and dates on screen are formatted in the app's language.
 *
 * `n.toLocaleString()` with no locale formats in the phone's language, not the
 * one chosen in the app: a French phone set to Arabic in Settings showed the
 * rank, the points and the monthly goal with French separators beside Arabic
 * copy. Pass `i18n.language`, as the rest of the app does.
 *
 * Text written for logs (`Logger.debug({ pickupDateLocal: ... })`) is exempt.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';

const SRC = join(__dirname, '..', '..');

const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);
const INTL_FORMATS = new Set([
  'NumberFormat',
  'DateTimeFormat',
  'RelativeTimeFormat',
  'PluralRules',
]);
const DEVELOPER_CALL = /^(?:Logger|NetworkLogger|console|Sentry|logger)\./u;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== '__mocks__' && entry !== 'dev') sourceFiles(full, out);
    } else if (/\.tsx?$/u.test(entry) && !/\.(?:test|d)\.tsx?$/u.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function isLogged(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isCallExpression(current) && DEVELOPER_CALL.test(current.expression.getText())) {
      return true;
    }
  }
  return false;
}

const isUndefined = (node: ts.Expression | undefined): boolean =>
  node === undefined || (ts.isIdentifier(node) && node.text === 'undefined');

/** Each call that formats in the phone's language, as `line: code`. */
export function deviceLocaleCalls(fileName: string, source: string): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const formatsOnDevice =
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        LOCALE_METHODS.has(node.expression.name.text) &&
        isUndefined(node.arguments[0])) ||
      (ts.isNewExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText() === 'Intl' &&
        INTL_FORMATS.has(node.expression.name.text) &&
        isUndefined(node.arguments?.[0]));
    if (formatsOnDevice && !isLogged(node)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push(`${line + 1}: ${node.getText(file)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('the scan', () => {
  it.each([
    ['a number', `<Text>{points.toLocaleString()}</Text>`],
    ['a date', `const d = new Date(x).toLocaleDateString();`],
    [
      'a time with options only',
      `const d = date.toLocaleTimeString(undefined, { hour: '2-digit' });`,
    ],
    ['a number format', `const f = new Intl.NumberFormat();`],
    [
      'a date format with no locale',
      `const f = new Intl.DateTimeFormat(undefined, { month: 'short' });`,
    ],
  ])('sees %s formatted in the phone language', (_shape, source) => {
    expect(deviceLocaleCalls('file.tsx', source)).toHaveLength(1);
  });

  it.each([
    ['a number in the app language', `<Text>{points.toLocaleString(i18n.language)}</Text>`],
    ['a date in a given locale', `const d = date.toLocaleDateString(locale, { day: 'numeric' });`],
    ['a number format in the app language', `const f = new Intl.NumberFormat(i18n.language);`],
    ['a logged value', `Logger.debug('order', { local: new Date().toLocaleString() });`],
    ['another method', `const s = items.toString();`],
  ])('ignores %s', (_shape, source) => {
    expect(deviceLocaleCalls('file.tsx', source)).toEqual([]);
  });
});

it('formats every number and date on screen in the app language', () => {
  const files = sourceFiles(SRC);
  expect(files.length).toBeGreaterThan(100);

  const found: string[] = [];
  for (const file of files) {
    const relative = file.slice(SRC.length + 1).replace(/\\/gu, '/');
    for (const hit of deviceLocaleCalls(file, readFileSync(file, 'utf8'))) {
      found.push(`${relative}:${hit}`);
    }
  }

  expect(found).toEqual([]);
});
