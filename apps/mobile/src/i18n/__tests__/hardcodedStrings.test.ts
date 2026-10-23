/**
 * A ratchet on user-facing English typed straight into the source.
 *
 * WHY THIS EXISTS RATHER THAN A FIX
 * ---------------------------------
 * The driver flow's six strings were fixed on 2026-08-28. Scanning for the
 * same defect elsewhere found 92 more across 33 files - empty states, modal
 * headings, button labels, `Save Changes`, `Delete Account`, `No offers found`.
 * A French or Arabic user sees every one of them in English.
 *
 * They are not fixed here for a reason that is worth stating plainly, because
 * "we ran out of time" and "this needs a different kind of review" are
 * different things and only one of them is true. Adding 92 strings means
 * writing 184 new French and Arabic translations. Producing those is
 * mechanical; *shipping them unreviewed* is a content decision, and this app's
 * French is its primary commercial language. That belongs in its own change
 * with a native reader on it, not folded into a design-token pass.
 *
 * UPDATE 2026-09-24 - the backlog was worked down
 * -----------------------------------------------
 * The owner asked for the fix, so it was done as its own change: every file
 * on the backlog was translated into en / fr / ar, plus about twenty strings
 * the detector could not see (alerts, toasts, template-literal labels, yup
 * validation messages). The French and Arabic are still unreviewed by a native
 * reader - that caveat above has not gone away, it has moved to the release.
 *
 * One file is left: EstablishmentDetailsScreen is an unreachable placeholder
 * ("details will be displayed here", a button wired to nothing). Nothing
 * navigates to it and no deep link targets it, so it is waiting on a decision
 * to delete it rather than on translations.
 *
 * UPDATE 2026-10-23 - the detector reads the syntax tree
 * ------------------------------------------------------
 * Testing in Arabic on a release build showed English the line-by-line regexes
 * could not see: "1 offer", "Filters", "Badges", `{'Privacy & Data'}`,
 * `'Casting…'`, `{'Voting Is Live!\nVote Now'}`, badge titles in a constant,
 * `offer.type.replace('_', ' ')`, `day${n !== 1 ? 's' : ''}`. Each was one
 * character class or one line break away from a pattern. The detector now
 * parses every file with the TypeScript compiler and asks of each string
 * where it ends up, not what it looks like:
 *
 *   1. JSX text                               <Text>Filters</Text>
 *   2. a literal JSX child or branch          {'Privacy & Data'}  {busy ? 'Casting…' : x}
 *   3. a literal in a text prop               detailsLabel={`${n} days left`}
 *   4. a literal alert or toast title/body    Alert.alert('Vote failed', ...)
 *   5. a literal label/title in an object     { title: 'Eco Warrior' }
 *   6. a plural made by hand                  n === 1 ? 'offer' : 'offers'   n !== 1 ? 's' : ''
 *   7. an enum turned into text               {offer.type.replace('_', ' ')}
 *
 * A plural made by hand is always wrong: Arabic has six plural forms and
 * French counts 0 as singular. Use an i18next plural key.
 *
 * Still invisible: a value rendered as is (`{tier}` from the server) and
 * English in service error messages. Those need review, not a parser.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..');

const isExempt = (rel: string): boolean =>
  rel.includes('__tests__') ||
  rel.includes('.test.') ||
  rel.includes('test-utils') ||
  rel.includes('__mocks__') ||
  /^dev[\\/]/u.test(rel);

function sourceFiles(dir: string, base = '', out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = join(base, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, rel, out);
      continue;
    }
    if (/\.tsx?$/u.test(entry) && !entry.endsWith('.d.ts') && !isExempt(rel)) out.push(full);
  }
  return out;
}

/** Props whose value is read by a person or a screen reader. */
const TEXT_PROPS = new Set([
  'title',
  'subtitle',
  'label',
  'sublabel',
  'placeholder',
  'description',
  'message',
  'text',
  'heading',
  'caption',
  'accessibilityLabel',
  'accessibilityHint',
  'buttonText',
  'ctaLabel',
  'emptyText',
  'headerTitle',
  'valueBadge',
  'progressLabel',
  'detailsLabel',
]);

/** Object keys that hold copy in option lists and metadata tables. */
const COPY_KEYS = new Set(['title', 'subtitle', 'label', 'sublabel', 'description']);

/** Names that read the same in every language. */
const PROPER_NOUNS = new Set([
  'WhatsApp',
  'Google',
  'Facebook',
  'Apple',
  'Instagram',
  'YouTube',
  'TikTok',
  'LinkedIn',
  'TND',
]);

const TOAST_OR_ALERT = /^(?:showAlert|show[A-Z][a-zA-Z]*Toast)$/u;

/** Words a person would read: two letters or more, outside the proper nouns. */
function hasWords(text: string): boolean {
  const words = text.match(/[A-Za-z][A-Za-z']+/gu) ?? [];
  return words.some(word => !PROPER_NOUNS.has(word));
}

/** An identifier-like token ('row', 'primary', 'bag-outline'), never copy. */
const isToken = (text: string): boolean => /^[a-z][a-zA-Z0-9_.-]*$/u.test(text.trim());

const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current)) {
    current = current.expression;
  }
  return current;
};

/** The literal text an expression can evaluate to, branch by branch. */
function literalTexts(node: ts.Expression): string[] {
  const expr = unwrap(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
  if (ts.isTemplateExpression(expr)) {
    return [[expr.head.text, ...expr.templateSpans.map(span => span.literal.text)].join(' ')];
  }
  if (ts.isConditionalExpression(expr)) {
    return [...literalTexts(expr.whenTrue), ...literalTexts(expr.whenFalse)];
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return literalTexts(expr.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...literalTexts(expr.left), ...literalTexts(expr.right)];
    }
  }
  return [];
}

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.LessThanEqualsToken,
]);

const isOne = (node: ts.Expression): boolean => {
  const expr = unwrap(node);
  return ts.isNumericLiteral(expr) && expr.text === '1';
};

/** `n === 1 ? 'offer' : 'offers'`, `n !== 1 ? 's' : ''`, `star > 1 ? keyA : keyB`. */
function isHandPlural(node: ts.ConditionalExpression): boolean {
  const condition = unwrap(node.condition);
  if (!ts.isBinaryExpression(condition) || !COMPARISONS.has(condition.operatorToken.kind)) {
    return false;
  }
  if (!isOne(condition.left) && !isOne(condition.right)) return false;
  const branches = [unwrap(node.whenTrue), unwrap(node.whenFalse)];
  return branches.every(
    branch => ts.isStringLiteral(branch) || ts.isNoSubstitutionTemplateLiteral(branch),
  );
}

/** `x.replace('_', ' ')` or `x.replace(/_/g, ' ')`: an enum value shown as words. */
function isEnumAsText(node: ts.Expression): boolean {
  const expr = unwrap(node);
  if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return false;
  if (!/^replace(?:All)?$/u.test(expr.expression.name.text)) return false;
  const [pattern, replacement] = expr.arguments;
  if (pattern === undefined || replacement === undefined) return false;
  const patternText = ts.isStringLiteral(pattern)
    ? pattern.text
    : ts.isRegularExpressionLiteral(pattern)
      ? pattern.text
      : '';
  return patternText.includes('_') && ts.isStringLiteral(replacement) && replacement.text === ' ';
}

const calleeName = (call: ts.CallExpression): string => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) {
    const owner = ts.isIdentifier(callee.expression) ? `${callee.expression.text}.` : '';
    return `${owner}${callee.name.text}`;
  }
  return '';
};

const propName = (name: ts.PropertyName | ts.JsxAttributeName): string =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : '';

/** Every hardcoded user-facing string in one file, as `line: text`. */
function findHardcoded(source: string, fileName = 'file.tsx'): string[] {
  // A .ts file read as TSX turns `<T>(x) => ...` generics into JSX text.
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const report = (node: ts.Node, text: string): void => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push(`${line + 1}: ${text.replace(/\s+/gu, ' ').trim()}`);
  };
  const reportLiterals = (node: ts.Expression, skipTokens: boolean): void => {
    for (const text of literalTexts(node)) {
      if (hasWords(text) && !(skipTokens && isToken(text))) report(node, text);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      if (hasWords(node.text)) report(node, node.text);
    } else if (ts.isJsxExpression(node) && node.expression !== undefined) {
      const parent = node.parent;
      if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) {
        reportLiterals(node.expression, false);
        if (isEnumAsText(node.expression)) report(node, 'enum shown as text');
      }
    } else if (ts.isJsxAttribute(node) && TEXT_PROPS.has(propName(node.name))) {
      const value = node.initializer;
      if (value !== undefined && ts.isStringLiteral(value)) {
        if (hasWords(value.text) && !isToken(value.text)) report(node, value.text);
      } else if (value !== undefined && ts.isJsxExpression(value) && value.expression) {
        reportLiterals(value.expression, true);
      }
    } else if (ts.isPropertyAssignment(node) && COPY_KEYS.has(propName(node.name))) {
      reportLiterals(node.initializer, true);
    } else if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name === 'Alert.alert' || TOAST_OR_ALERT.test(name.split('.').pop() ?? '')) {
        for (const arg of node.arguments.slice(0, 2)) reportLiterals(arg, true);
      }
    } else if (ts.isConditionalExpression(node) && isHandPlural(node)) {
      report(node, 'plural made by hand');
    }
    ts.forEachChild(node, visit);
  };

  visit(file);
  return found;
}

const countHardcoded = (source: string): number => findHardcoded(source).length;

const scan = (): Map<string, string[]> => {
  const found = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    const hits = findHardcoded(readFileSync(file, 'utf8'), file);
    if (hits.length === 0) continue;
    const rel = file
      .slice(SRC.length + 1)
      .split('\\')
      .join('/');
    found.set(rel, hits);
  }
  return found;
};

/**
 * Lower a number when you translate a file's strings; delete the line at zero.
 * Re-measured on 2026-10-23 with the syntax-tree detector.
 */
const BACKLOG: Readonly<Record<string, number>> = {
  'features/establishments/screens/EstablishmentDetailsScreen.tsx': 6,
};

describe('the detector', () => {
  // Replaces the old "backlog is larger than 20" sanity check, which could
  // only pass while the defect it guards against was still widespread. This
  // proves each shape is seen, whatever the backlog happens to be.
  const SHOULD_COUNT: Array<[string, string]> = [
    ['text node', `<Text>\n  Save changes\n</Text>`],
    ['multi-line text node', `<Text>\n  Your data is stored\n  securely here.\n</Text>`],
    ['inline text', `<Text style={s}>No results found</Text>`],
    ['single word', `<Text>\n  Filters\n</Text>`],
    ['quoted child', `<Text>\n  {'Failed to load data'}\n</Text>`],
    ['quoted child with a symbol', `<Text>{'Privacy & Data'}</Text>`],
    ['quoted child with a line break', `<Text>{'Voting Is Live!\\nVote Now'}</Text>`],
    ['quoted ternary branch', `<Text>{busy\n  ? 'Please wait'\n  : 'Try again'}</Text>`],
    ['ternary branch with an ellipsis', `<Text>{busy ? 'Casting…' : t('vote')}</Text>`],
    ['alert title', `Alert.alert('Vote failed', message);`],
    ['toast title', `showSuccessToast('Profile updated');`],
    ['template child', `<Text>{\`Your vote carries \${n} pts\`}</Text>`],
    ['template prop', `<Badge label={\`Starts at \${time}\`} />`],
    ['template prop starting with a value', `<Row detailsLabel={\`\${n} days left\`} />`],
    ['string prop', `<Button title='Save changes' />`],
    ['a title in a metadata table', `const BADGES = { a: { title: 'Eco Warrior' } };`],
    ['a label in an option list', `const OPTIONS = [{ value: 'pizza', label: 'Pizza' }];`],
    ['hand-made plural', `<Text>\n  {n} {n === 1 ? 'offer' : 'offers'}\n</Text>`],
    ['capitalised hand-made plural', `<Text>{n === 1 ? 'Bag' : 'Bags'}</Text>`],
    ['suffix plural', `const s = \`\${n} day\${n !== 1 ? 's' : ''}\`;`],
    ['plural key picked by hand', `t(star > 1 ? 'a.starPlural' : 'a.star', { count: star })`],
    ['enum shown as text', `<Text>{offer.type.replace('_', ' ')}</Text>`],
  ];

  it.each(SHOULD_COUNT)('sees a %s', (_shape, source) => {
    expect(countHardcoded(source)).toBeGreaterThan(0);
  });

  it('counts a multi-line string once, not once per line', () => {
    expect(countHardcoded(`<Text>\n  Your data is stored\n  securely here.\n</Text>`)).toBe(1);
  });

  const SHOULD_NOT_COUNT: Array<[string, string]> = [
    ['a translated child', `<Text>\n  {t('profile.saveChanges')}\n</Text>`],
    ['a JSX ternary branch', `() =>\n  isFetchingNextPage ? (\n    <View />\n  ) : null`],
    ['a nullish continuation', `const q =\n  offer.availableQuantity ??\n  0;`],
    ['a proper noun', `<Text>\n  WhatsApp\n</Text>`],
    ['symbols and numbers', `<Text>{n}/{total} • {'%'}</Text>`],
    ['a comment', `// Shows the Save changes button\n<View />`],
    ['a translated alert', `Alert.alert(t('voting.voteFailedTitle'), body);`],
    ['a translated template', `<Text>{t('offers.startsAt', { time })}</Text>`],
    ['a translated plural', `<Text>{t('offers.offerCount', { count: n })}</Text>`],
    ['a style ternary', `const s = { flexDirection: isRTL ? 'row-reverse' : 'row' };`],
    ['a token prop', `<Icon name='bag' accessibilityRole='button' testID='offer-row' />`],
    ['a navigation route', `navigation.reset({ index: 0, routes: [{ name: 'Login' }] });`],
    ['a log message', `Logger.error('Failed to load offers', {}, error);`],
    ['an id built from a value', `<Row label={\`row-\${id}\`} />`],
  ];

  it.each(SHOULD_NOT_COUNT)('ignores %s', (_shape, source) => {
    expect(countHardcoded(source)).toBe(0);
  });
});

describe('hardcoded user-facing strings', () => {
  const found = scan();

  it('scans a non-empty set of screens, so the ratchet cannot pass vacuously', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(100);
  });

  it('has no file with more hardcoded strings than recorded', () => {
    const grown = [...found.entries()]
      .filter(([file, hits]) => hits.length > (BACKLOG[file] ?? 0))
      .map(
        ([file, hits]) =>
          `${file}: was ${BACKLOG[file] ?? 0}, now ${hits.length}\n  ${hits.join('\n  ')}`,
      );

    // A new string here means a French or Arabic user will read English. Route
    // it through t() and add the key to en, fr and ar together.
    expect(grown).toEqual([]);
  });

  it('lists no file that has already been cleaned up', () => {
    // Keeps the backlog honest downward: a stale entry would silently license
    // new strings in a file somebody had already finished.
    const stale = Object.entries(BACKLOG)
      .filter(([file, n]) => (found.get(file)?.length ?? 0) < n)
      .map(([file, n]) => `${file}: recorded ${n}, now ${found.get(file)?.length ?? 0} - lower it`);

    expect(stale).toEqual([]);
  });

  it('keeps the driver flow at zero, since that is the part that was fixed', () => {
    const driver = [...found.keys()].filter(f => f.startsWith('features/driver/'));
    expect(driver).toEqual([]);
  });
});
