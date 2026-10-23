/**
 * Every key the code asks for exists.
 *
 * localeParity proves fr and ar have what en has; nothing proved en has what
 * the code asks for. A key typed in a component and never added to en.json
 * renders as its own path ("orders.a11yRateStar") in every language, and no
 * type-check or render test notices unless it asserts on that exact text.
 *
 * Reads the source with the TypeScript parser and collects each literal key:
 * `t('a.b')`, `i18n.t('a.b')`, `` t(`a.b`) ``, `<Trans i18nKey='a.b' />`, and
 * the tables screens translate later (`labelKey: 'a.b'`, `titleKey`, any
 * property named `...Key`), which `t(meta.titleKey)` hides from a call scan.
 * A key built at runtime (`t(\`orders.status.${s}\`)`) cannot be read here;
 * those are covered by the tests of the tables that build them.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript';

import en from '../locales/en.json';

const SRC = join(__dirname, '..', '..');
const PLURAL_SUFFIXES = ['_zero', '_one', '_two', '_few', '_many', '_other'];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__') sourceFiles(full, out);
    } else if (/\.tsx?$/u.test(entry) && !/\.(?:test|d)\.tsx?$/u.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Leaf paths of en.json; a path to an object is not a key t() can render. */
function leafPaths(node: unknown, path = '', out = new Set<string>()): Set<string> {
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      leafPaths(value, path === '' ? key : `${path}.${key}`, out);
    }
  } else {
    out.add(path);
  }
  return out;
}

const literalText = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;

/**
 * `...Key` properties that hold something other than a translation key.
 * `detailedKey` is ReviewModal's backend rating field (`foodQuality`).
 */
const NOT_TRANSLATION_KEYS = new Set([
  'storageKey',
  'cacheKey',
  'queryKey',
  'apiKey',
  'publicKey',
  'detailedKey',
]);

const isKeyTableProperty = (node: ts.PropertyAssignment): boolean => {
  const name = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : '';
  return name.endsWith('Key') && !NOT_TRANSLATION_KEYS.has(name);
};

const isTranslateCall = (callee: ts.Expression): boolean =>
  (ts.isIdentifier(callee) && callee.text === 't') ||
  (ts.isPropertyAccessExpression(callee) && callee.name.text === 't');

/** Literal translation keys in one file. */
export function literalKeys(fileName: string, source: string): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const keys: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isTranslateCall(node.expression)) {
      const key = literalText(node.arguments[0]);
      if (key !== undefined) keys.push(key);
    } else if (
      ts.isJsxAttribute(node) &&
      node.name.getText(tree) === 'i18nKey' &&
      node.initializer !== undefined
    ) {
      const init = node.initializer;
      const key = ts.isJsxExpression(init) ? literalText(init.expression) : literalText(init);
      if (key !== undefined) keys.push(key);
    } else if (ts.isPropertyAssignment(node) && isKeyTableProperty(node)) {
      const key = literalText(node.initializer);
      if (key !== undefined) keys.push(key);
    }
    ts.forEachChild(node, visit);
  };

  visit(tree);
  return keys;
}

const EN = leafPaths(en);
const exists = (key: string): boolean =>
  EN.has(key) || PLURAL_SUFFIXES.some(suffix => EN.has(`${key}${suffix}`));

function usedKeys(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    const relative = file.slice(SRC.length + 1).replace(/\\/gu, '/');
    for (const key of literalKeys(file, readFileSync(file, 'utf8'))) {
      used.set(key, [...(used.get(key) ?? []), relative]);
    }
  }
  return used;
}

it.each([
  ['a t() call', `t('a.b')`, 'a.b'],
  ['i18n.t()', `i18n.t('a.b', { count })`, 'a.b'],
  ['a template without substitutions', 't(`a.b`)', 'a.b'],
  ['a Trans key', `const x = <Trans i18nKey='a.b' />;`, 'a.b'],
  ['a Trans key in braces', `const x = <Trans i18nKey={'a.b'} />;`, 'a.b'],
  ['a table entry', `const tiers = { bronze: { labelKey: 'a.b', color: 'x' } };`, 'a.b'],
  ['a quoted table entry', `const x = { 'titleKey': 'a.b' };`, 'a.b'],
])('reads %s', (_shape, source, key) => {
  expect(literalKeys('file.tsx', source)).toEqual([key]);
});

it('leaves keys built at runtime to the tables that build them', () => {
  expect(literalKeys('file.ts', "t(`orders.status.${s}`); t(key); format('a.b');")).toEqual([]);
});

it('ignores ...Key properties that are not translation keys', () => {
  expect(literalKeys('file.ts', `const s = { storageKey: 'app.state', label: 'a.b' };`)).toEqual(
    [],
  );
});

it('counts a plural key by its suffixes, and an object path as missing', () => {
  expect(exists('offers.offerCount')).toBe(true);
  expect(exists('errors.byType.network.message')).toBe(true);
  expect(exists('errors.byType.network')).toBe(false);
});

it('scans the app, so it cannot pass on an empty read', () => {
  expect(usedKeys().size).toBeGreaterThan(500);
});

it('finds every literal key in en.json', () => {
  const missing = [...usedKeys()]
    .filter(([key]) => !exists(key))
    .map(([key, files]) => `${key}  <-  ${[...new Set(files)].join(', ')}`)
    .sort();

  expect(missing).toEqual([]);
});
