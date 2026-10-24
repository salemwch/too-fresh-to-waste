/**
 * DESIGN.md §13.10, enforced where it can drift: "Bottom-centre on mobile ...
 * Success auto-dismisses at 4s. Errors do not auto-dismiss and carry a close
 * button."
 *
 * Placement belongs to the one `<Toast>` root (ToastHost); a call site that
 * passes its own `position` or offset moves that toast off the rule. An error
 * toast must stay (`ERROR_TOAST_STAYS`) and a success toast must not pick its
 * own time. The scan reads every `Toast.show` in the app's source, so a new
 * call site that breaks the rule fails here, not on a device.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..');
const PLACEMENT_KEYS = new Set(['position', 'topOffset', 'bottomOffset']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== '__mocks__') sourceFiles(full, out);
      continue;
    }
    if (/\.tsx?$/u.test(entry) && !/\.(test|spec)\./u.test(entry)) out.push(full);
  }
  return out;
}

/** Every rule a `Toast.show({...})` breaks, as `line: reason`. */
function violations(source: string, fileName = 'file.tsx'): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const at = (node: ts.Node): number =>
    file.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  const checkOptions = (options: ts.ObjectLiteralExpression): void => {
    let type = '';
    let stays = false;
    let visibility: ts.Expression | undefined;
    for (const prop of options.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (prop.expression.getText() === 'ERROR_TOAST_STAYS') stays = true;
        continue;
      }
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
      const name = prop.name.getText();
      if (PLACEMENT_KEYS.has(name)) found.push(`${at(prop)}: sets ${name}`);
      if (!ts.isPropertyAssignment(prop)) continue;
      if (name === 'type' && ts.isStringLiteral(prop.initializer)) type = prop.initializer.text;
      if (name === 'visibilityTime') visibility = prop.initializer;
      if (name === 'autoHide' && prop.initializer.kind === ts.SyntaxKind.FalseKeyword) {
        stays = true;
      }
    }
    if (type === 'error' && !stays) found.push(`${at(options)}: an error that hides by itself`);
    if (type === 'success' && visibility && visibility.getText() !== 'SUCCESS_TOAST_MS') {
      found.push(`${at(options)}: a success with its own time`);
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === 'Toast.show' &&
      node.arguments[0] !== undefined
    ) {
      const options = node.arguments[0];
      if (ts.isObjectLiteralExpression(options)) checkOptions(options);
      // `Toast.show(cond ? {...} : {...})`
      if (ts.isConditionalExpression(options)) {
        for (const branch of [options.whenTrue, options.whenFalse]) {
          if (ts.isObjectLiteralExpression(branch)) checkOptions(branch);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('the toast rule scanner', () => {
  it.each([
    ['a position', `Toast.show({ type: 'info', text1: a, position: 'top' });`],
    ['a top offset', `Toast.show({ type: 'info', text1: a, topOffset: 60 });`],
    ['an error that hides by itself', `Toast.show({ type: 'error', text1: a });`],
    ['an error with a time', `Toast.show({ type: 'error', text1: a, visibilityTime: 4000 });`],
    [
      'a success with its own time',
      `Toast.show({ type: 'success', text1: a, visibilityTime: 3000 });`,
    ],
    [
      'an error in a conditional',
      `Toast.show(x ? { type: 'error', text1: a } : { type: 'info', text1: b });`,
    ],
  ])('sees %s', (_shape, source) => {
    expect(violations(source)).not.toEqual([]);
  });

  it.each([
    ['an error that stays', `Toast.show({ type: 'error', text1: a, ...ERROR_TOAST_STAYS });`],
    ['an error with autoHide false', `Toast.show({ type: 'error', text1: a, autoHide: false });`],
    [
      'a success at the rule time',
      `Toast.show({ type: 'success', text1: a, visibilityTime: SUCCESS_TOAST_MS });`,
    ],
    ['a success with the default time', `Toast.show({ type: 'success', text1: a });`],
    ['an info with its own time', `Toast.show({ type: 'info', text1: a, visibilityTime: 5000 });`],
  ])('accepts %s', (_shape, source) => {
    expect(violations(source)).toEqual([]);
  });
});

describe('every toast in the app', () => {
  it('reads a non-empty set of files, so it cannot pass vacuously', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(100);
  });

  it('follows DESIGN.md §13.10', () => {
    const broken = sourceFiles(SRC).flatMap(file =>
      violations(readFileSync(file, 'utf8'), file).map(
        v =>
          `${file
            .slice(SRC.length + 1)
            .split('\\')
            .join('/')}:${v}`,
      ),
    );
    expect(broken).toEqual([]);
  });
});
