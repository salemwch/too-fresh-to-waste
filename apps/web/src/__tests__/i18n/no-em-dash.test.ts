import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { MISSING_VALUE } from '@/lib/format';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

/**
 * No em dash on screen (owner, 2026-12-04): prose uses " - ", and an empty
 * value reads "-". This holds every message in en, fr and ar, the shared
 * empty-value placeholder, and every string or JSX text in the app's source,
 * so an em dash cannot come back through a translation, a placeholder or a
 * literal. Comments and test names are not shown to anyone and are skipped.
 */

const EM_DASH = '—';
const SRC = path.resolve(__dirname, '../..');

function messagesWithEmDash(messages: unknown, prefix = ''): string[] {
  if (typeof messages === 'string') return messages.includes(EM_DASH) ? [prefix] : [];
  if (!messages || typeof messages !== 'object') return [];
  return Object.entries(messages).flatMap(([key, value]) =>
    messagesWithEmDash(value, prefix ? `${prefix}.${key}` : key),
  );
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return /\.(tsx?|mjs|js)$/.test(entry.name) && !/\.test\.|\.spec\./.test(entry.name)
      ? [full]
      : [];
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

  it('an empty value reads "-"', () => {
    expect(MISSING_VALUE).toBe('-');
  });

  it('no string or JSX text in the app source holds an em dash', () => {
    const found = sourceFiles(SRC).flatMap(file =>
      literalsWithEmDash(path.relative(SRC, file), fs.readFileSync(file, 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it('the source check sees a string, JSX text and a template, and skips a comment', () => {
    const sample = [
      `// a comment ${EM_DASH} is skipped`,
      `export const label = '${EM_DASH}';`,
      `export const row = <p>a ${EM_DASH} b</p>;`,
      'export const tail = `x${y} ' + EM_DASH + '`;',
    ].join('\n');
    expect(literalsWithEmDash('sample.tsx', sample)).toEqual([
      'sample.tsx:2',
      'sample.tsx:3',
      'sample.tsx:4',
    ]);
  });
});
