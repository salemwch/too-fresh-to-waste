/**
 * No calendar boundary is built in the server's zone.
 *
 * Business days, months and years are Tunis ones (Africa/Tunis, UTC+1); only
 * Twilio SMS usage is counted in UTC days, explicitly. Two shapes read the
 * server's own zone instead, which is UTC in production, so they start every
 * Tunis day, month and year an hour late:
 *
 * - `new Date(y, m, d)`: the multi-argument constructor is a wall-clock time in
 *   the server's zone. Use `TimezoneUtil.getStartOfDay/Month/Quarter/Year`.
 * - `date.setHours(0, 0, 0, 0)` (any literal hour): pins a wall-clock time in
 *   the server's zone. Use `TimezoneUtil`, or `setUTCHours` where UTC is meant.
 *
 * Both shapes are matched exactly, on the parsed source rather than by regex,
 * so a comment or a string never counts. Day arithmetic (`setDate(getDate() +
 * n)`) and `Date.UTC(...)` are not boundaries and are not matched.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..', '..');

type Form = 'new Date(y, m, ...)' | 'setHours(<literal>, ...)';

/**
 * file -> how many of a form it may keep, and why. A count, not a blanket
 * exemption, so a second site in the same file still fails.
 */
const ALLOWED: Record<string, { form: Form; count: number; why: string }> = {
  'payments/services/merchant-commission.service.ts': {
    form: 'new Date(y, m, ...)',
    count: 1,
    why:
      "the merchant's commission statement month is money: moving its boundary " +
      'waits on an owner decision',
  },
};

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

/** The server-zone boundary form `node` is, or null. */
function serverZoneForm(node: ts.Node): Form | null {
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'Date' &&
    (node.arguments?.length ?? 0) >= 2
  ) {
    return 'new Date(y, m, ...)';
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'setHours' &&
    node.arguments[0] !== undefined &&
    ts.isNumericLiteral(node.arguments[0])
  ) {
    return 'setHours(<literal>, ...)';
  }
  return null;
}

function formsIn(code: string, fileName = 'x.ts'): Form[] {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const found: Form[] = [];
  const visit = (node: ts.Node): void => {
    const form = serverZoneForm(node);
    if (form) {
      found.push(form);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function violations(): string[] {
  const out: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const name = relative(SRC, file).split(sep).join('/');
    const forms = formsIn(readFileSync(file, 'utf8'), file);
    const allowed = ALLOWED[name];
    for (const form of new Set(forms)) {
      const count = forms.filter(f => f === form).length;
      const permitted = allowed?.form === form ? allowed.count : 0;
      if (count > permitted) {
        out.push(`${name}: ${count} x ${form}`);
      }
    }
  }
  return out;
}

describe('calendar boundaries are never built in the server zone', () => {
  it('scans the backend, so the check cannot pass vacuously', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(200);
  });

  it('finds no server-zone day, month or year boundary', () => {
    expect(violations()).toEqual([]);
  });

  it('keeps every allowance in use, so a fixed site loses its exemption', () => {
    for (const [name, { form, count }] of Object.entries(ALLOWED)) {
      const forms = formsIn(readFileSync(join(SRC, name), 'utf8'), name);
      expect({ name, count: forms.filter(f => f === form).length }).toEqual({ name, count });
    }
  });

  it('detects the shapes it claims to, and nothing else (self-test)', () => {
    expect(formsIn('new Date(now.getFullYear(), now.getMonth(), now.getDate());')).toEqual([
      'new Date(y, m, ...)',
    ]);
    expect(formsIn('new Date(2026, 0, 1);')).toEqual(['new Date(y, m, ...)']);
    expect(formsIn('d.setHours(0, 0, 0, 0);')).toEqual(['setHours(<literal>, ...)']);
    expect(formsIn('d.setHours(23, 59, 59, 999);')).toEqual(['setHours(<literal>, ...)']);

    expect(formsIn('new Date();')).toEqual([]);
    expect(formsIn('new Date(now.getTime() - 7 * DAY);')).toEqual([]);
    expect(formsIn("new Date('2026-01-01T00:00:00Z');")).toEqual([]);
    expect(formsIn('new Date(Date.UTC(y, m, 1));')).toEqual([]);
    expect(formsIn('d.setUTCHours(0, 0, 0, 0);')).toEqual([]);
    expect(formsIn('d.setHours(d.getHours() + 1);')).toEqual([]);
    expect(formsIn('// new Date(y, m, d) and d.setHours(0, 0, 0, 0)')).toEqual([]);
    expect(formsIn("const s = 'new Date(y, m, d)';")).toEqual([]);
  });
});
