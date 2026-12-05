/**
 * No em dash on screen (owner, 2026-12-04): prose uses " - ", and a value
 * that is not there reads "-". This holds every message in en, fr and ar, the
 * shared placeholder, and every string, template part or JSX text in the
 * app's source (an accessibility label is a string too), so an em dash cannot
 * come back through a translation, a placeholder or a literal. Comments are
 * not shown to anyone and are skipped; so are test files.
 *
 * The web holds the same rule in `apps/web/src/__tests__/i18n/no-em-dash.test.ts`.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import * as ts from 'typescript';

import { MISSING_VALUE } from '@/utils/strings';

import ar from '../locales/ar.json';
import en from '../locales/en.json';
import fr from '../locales/fr.json';

const EM_DASH = '—';
const SRC = resolve(__dirname, '../..');

/** Every message key path whose text holds an em dash. */
function messagesWithEmDash(messages: unknown, prefix = ''): string[] {
  if (typeof messages === 'string') return messages.includes(EM_DASH) ? [prefix] : [];
  if (!messages || typeof messages !== 'object') return [];
  return Object.entries(messages).flatMap(([key, value]) =>
    messagesWithEmDash(value, prefix ? `${prefix}.${key}` : key),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.(tsx?|js)$/.test(entry.name) && !/\.test\.|\.spec\./.test(entry.name) ? [full] : [];
  });
}

/** Each string literal, template part or JSX text holding an em dash, as `name:line`. */
function literalsWithEmDash(name: string, text: string): string[] {
  if (!text.includes(EM_DASH)) return [];
  const kind = name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const shown =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node);
    if (shown && node.getText(source).includes(EM_DASH)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(`${name}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('no em dash on screen', () => {
  it.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ] as const)('no %s message holds an em dash', (_locale, messages) => {
    expect(messagesWithEmDash(messages)).toEqual([]);
  });

  it('a value that is not there reads "-"', () => {
    expect(MISSING_VALUE).toBe('-');
  });

  it('no string or JSX text in the app source holds an em dash', () => {
    const found = sourceFiles(SRC).flatMap(file =>
      literalsWithEmDash(relative(SRC, file), readFileSync(file, 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it('the source check sees a string, JSX text, a template and a label, and skips a comment', () => {
    const sample = [
      `// a comment ${EM_DASH} is skipped`,
      `export const label = '${EM_DASH}';`,
      `export const row = <Text>a ${EM_DASH} b</Text>;`,
      'export const tail = `x${y} ' + EM_DASH + '`;',
      `export const tap = <Pressable accessibilityLabel={\`\${a} ${EM_DASH} \${b}\`} />;`,
    ].join('\n');
    expect(literalsWithEmDash('sample.tsx', sample)).toEqual([
      'sample.tsx:2',
      'sample.tsx:3',
      'sample.tsx:4',
      'sample.tsx:5',
    ]);
  });

  it('the message check finds a nested key', () => {
    expect(messagesWithEmDash({ a: { b: `x ${EM_DASH} y`, c: 'fine' } })).toEqual(['a.b']);
  });
});
