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
 * One file was left: EstablishmentDetailsScreen, an unreachable placeholder
 * ("details will be displayed here", a button wired to nothing). Nothing
 * navigated to it and no deep link targeted it. The owner chose to delete it
 * (2026-10-23), so the backlog is empty.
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
 * UPDATE 2026-10-23 - what the first syntax-tree version missed
 * --------------------------------------------------------------
 * The review of that change found shapes the old regexes had caught and this
 * did not, and copy it never looked at. Also seen now:
 *
 *   3. any prop or option named like copy     confirmText=, headerBackTitle:, cancel:
 *   6. a plural picked by hand between keys   n === 1 ? t('a.one') : t('a.many')
 *   8. copy held in a variable or a default   const title = edit ? 'Edit offer' : 'New offer'
 *   9. an English fallback                    name ?? 'Location'
 *
 * Still invisible: a value rendered as is (`{tier}` from the server) and
 * English in thrown errors, which are logged; screens show translated copy
 * for them (utils/serviceError.ts).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..');

const isExempt = (rel: string): boolean =>
  rel.includes('__tests__') ||
  rel.includes('.test.') ||
  // Reassure render-count tests: never bundled, never shown to a user.
  rel.includes('__perf__') ||
  rel.includes('test-utils') ||
  rel.includes('__mocks__') ||
  /^dev[\\/]/u.test(rel) ||
  // The logger itself: everything it formats goes to the log.
  /^utils[\\/]logger\.ts$/u.test(rel);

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

/** Object keys that hold copy in option lists, metadata tables and native prompts. */
const COPY_KEYS = new Set(['title', 'subtitle', 'label', 'sublabel', 'description', 'cancel']);

/**
 * Any other name that says it holds copy: `confirmText`, `headerBackTitle`,
 * `emptyLabel`. `Message` only for props: an object's `message` is as often a
 * log or an error as it is copy.
 */
const COPY_SUFFIX = /(?:Text|Label|Title|Subtitle|Placeholder|Hint|Caption|Heading|Description)$/u;
/**
 * A number and a word: `'+10 pts'`, `'3 bags'`, `'5 min'`. Copy whatever the
 * key holding it is called, which the name rules above cannot see
 * (`points: '+10 pts'` in an earn table shipped English to Arabic users).
 * The space is required, so `'16px'` and `'2x'` are not counted. One letter is
 * enough (`'5 m'`, `'2 h'`): French and Arabic write those units differently.
 */
const COUNTED_UNIT = /^[+\-−]?\d[\d.,]*\s+\p{L}/u;
/**
 * The same shape built from a value: `` `+${n} pts` ``, `` `${hours} h` ``. A
 * word right after a substitution, past a space. `` `${a} ${b}` ``,
 * `` `${x}px` `` and `` `${base}/offers` `` have none.
 */
const UNIT_AFTER_VALUE = /^\s+\p{L}/u;
const isCopyProp = (name: string): boolean =>
  TEXT_PROPS.has(name) || COPY_SUFFIX.test(name) || /Message$/u.test(name);
const isCopyKey = (name: string): boolean =>
  !NOT_COPY_NAMES.has(name) && (COPY_KEYS.has(name) || COPY_SUFFIX.test(name));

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

const TOAST_OR_ALERT = /^(?:showAlert|show[A-Z][a-zA-Z]*(?:Toast|Alert))$/u;

/**
 * Names whose value is an identifier even when it reads like a word: a
 * component's `displayName`, an icon family, a route, and a language's own
 * name for itself (`nativeLabel: 'Français'`), which every locale shows as is.
 */
const NOT_COPY_NAMES = new Set([
  'displayName',
  'family',
  'iconFamily',
  'initialRouteName',
  'nativeLabel',
]);

/** Words a person would read: two letters or more, outside the proper nouns. */
function hasWords(text: string): boolean {
  const words = text.match(/[A-Za-z][A-Za-z']+/gu) ?? [];
  return words.some(word => !PROPER_NOUNS.has(word));
}

/** An identifier-like token ('row', 'primary', 'bag-outline'), never copy. */
const isToken = (text: string): boolean => /^[a-z][a-zA-Z0-9_.-]*$/u.test(text.trim());

/** Header and protocol words that are not read by a person. */
const TECHNICAL = new Set(['Bearer', 'Basic', 'Content-Type', 'Authorization']);

/**
 * A sentence or a capitalised word ('Location', 'Edit offer', 'Try again.'):
 * what a variable or a fallback holds when it is copy. Keys, routes, codes
 * ('GET', 'TND', 'app.state') do not start with one capital and a lower case.
 */
function looksLikeCopy(text: string): boolean {
  const trimmed = text.trim();
  if (TECHNICAL.has(trimmed) || PROPER_NOUNS.has(trimmed)) return false;
  // An HTTP header name: 'Idempotency-Key', 'X-Request-Id'.
  if (/^(?:[A-Z][A-Za-z]*-)+[A-Z][A-Za-z]*$/u.test(trimmed)) return false;
  return /^[A-Z][a-z]+(?:[\s'’,;:.!?-]+[A-Za-z]+)*[.!?…:]?$/u.test(trimmed);
}

/** Log, analytics and crash-report calls: `Logger.warn`, `logErrorRateLimited`. */
const DEVELOPER_CALL =
  /^(?:(?:Logger|NetworkLogger|console|Sentry|logger|SafeAnalytics|Analytics)\.|log[A-Z]\w*$)/u;

/** Inside a class that extends `Error` or a class named `...Error`. */
function extendsError(node: ts.Node): boolean {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (!ts.isClassDeclaration(current) && !ts.isClassExpression(current)) continue;
    return (current.heritageClauses ?? []).some(clause =>
      clause.types.some(type => /Error$/u.test(type.expression.getText())),
    );
  }
  return false;
}

/** Inside a log call, a thrown error or a type: written for developers, not users. */
function isDeveloperText(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isThrowStatement(current) || ts.isNewExpression(current)) return true;
    // The message an Error subclass hands to `super(...)`: a thrown error's text.
    if (
      ts.isCallExpression(current) &&
      current.expression.kind === ts.SyntaxKind.SuperKeyword &&
      extendsError(current)
    ) {
      return true;
    }
    if (ts.isTypeNode(current) || ts.isImportDeclaration(current)) return true;
    if (ts.isCallExpression(current) && DEVELOPER_CALL.test(current.expression.getText())) {
      return true;
    }
  }
  return false;
}

/**
 * Never shown to a user: under `__DEV__`, or marked with a reason. A marker is
 * a comment `i18n-exempt: <why>` before the statement, declaration or member
 * that holds the text; without a reason it does not count.
 */
const EXEMPT_MARKER = /i18n-exempt:\s*\S/u;

function isSkipped(node: ts.Node, source: string): boolean {
  let child: ts.Node = node;
  for (
    let current = node.parent;
    current !== undefined;
    child = current, current = current.parent
  ) {
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      current.right === child &&
      current.left.getText() === '__DEV__'
    ) {
      return true;
    }
    if (
      ts.isIfStatement(current) &&
      current.thenStatement === child &&
      current.expression.getText() === '__DEV__'
    ) {
      return true;
    }
  }
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    const comments = ts.getLeadingCommentRanges(source, current.getFullStart()) ?? [];
    if (comments.some(range => EXEMPT_MARKER.test(source.slice(range.pos, range.end)))) {
      return true;
    }
  }
  return false;
}

/**
 * The name a value is given: the prop, key, variable or parameter it is the
 * value of, or the property it is assigned to. '' when it has none.
 */
function ownerName(node: ts.Node): string {
  let child: ts.Node = node;
  for (
    let current = node.parent;
    current !== undefined;
    child = current, current = current.parent
  ) {
    if (isAssignment(current)) {
      if (current.right !== child) return '';
      const target = current.left;
      if (ts.isPropertyAccessExpression(target)) return target.name.text;
      return ts.isIdentifier(target) ? target.text : '';
    }
    if (
      ts.isBinaryExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isConditionalExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isJsxExpression(current)
    ) {
      continue;
    }
    if (
      (ts.isJsxAttribute(current) ||
        ts.isPropertyAssignment(current) ||
        ts.isVariableDeclaration(current) ||
        ts.isParameter(current)) &&
      (ts.isIdentifier(current.name) || ts.isStringLiteral(current.name))
    ) {
      return current.name.text;
    }
    return '';
  }
  return '';
}

/** `a = b` and `a += b`. */
function isAssignment(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
      node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
  );
}

const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current)) {
    current = current.expression;
  }
  return current;
};

interface LiteralPart {
  node: ts.Node;
  text: string;
}

/**
 * The literal text an expression can evaluate to, branch by branch, with the
 * literal it comes from: two rules that read the same literal report it once.
 */
function literalParts(node: ts.Expression): LiteralPart[] {
  const expr = unwrap(node);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [{ node: expr, text: expr.text }];
  }
  if (ts.isTemplateExpression(expr)) {
    const text = [expr.head.text, ...expr.templateSpans.map(span => span.literal.text)].join(' ');
    return [{ node: expr, text }];
  }
  if (ts.isConditionalExpression(expr)) {
    return [...literalParts(expr.whenTrue), ...literalParts(expr.whenFalse)];
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return literalParts(expr.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...literalParts(expr.left), ...literalParts(expr.right)];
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

const isTranslation = (node: ts.Expression): boolean =>
  ts.isCallExpression(node) &&
  ((ts.isIdentifier(node.expression) && node.expression.text === 't') ||
    (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 't'));

/**
 * `n === 1 ? 'offer' : 'offers'`, `n !== 1 ? 's' : ''`, `star > 1 ? keyA : keyB`,
 * and `n === 1 ? t('a.one') : t('a.many')`: two keys picked by hand are the
 * same defect as two words.
 */
function isHandPlural(node: ts.ConditionalExpression): boolean {
  const condition = unwrap(node.condition);
  if (!ts.isBinaryExpression(condition) || !COMPARISONS.has(condition.operatorToken.kind)) {
    return false;
  }
  if (!isOne(condition.left) && !isOne(condition.right)) return false;
  const branches = [unwrap(node.whenTrue), unwrap(node.whenFalse)];
  return (
    branches.every(
      branch => ts.isStringLiteral(branch) || ts.isNoSubstitutionTemplateLiteral(branch),
    ) || branches.every(isTranslation)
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
  const reported = new Set<ts.Node>();
  const report = (node: ts.Node, text: string): void => {
    if (reported.has(node) || isSkipped(node, source)) return;
    reported.add(node);
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push(`${line + 1}: ${text.replace(/\s+/gu, ' ').trim()}`);
  };
  const reportLiterals = (node: ts.Expression, skipTokens: boolean): void => {
    for (const part of literalParts(node)) {
      if (hasWords(part.text) && !(skipTokens && isToken(part.text))) report(part.node, part.text);
    }
  };
  /** Values whose name or place says nothing: only what reads as copy. */
  const reportCopyLike = (node: ts.Expression): void => {
    if (isDeveloperText(node) || NOT_COPY_NAMES.has(ownerName(node))) return;
    for (const part of literalParts(node)) {
      if (looksLikeCopy(part.text)) report(part.node, part.text);
    }
  };
  /** `label += ', sold out'`: a clause added to text is copy whatever its case. */
  const reportAppended = (node: ts.Expression): void => {
    if (isDeveloperText(node)) return;
    reportLiterals(node, true);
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
    } else if (ts.isJsxAttribute(node) && isCopyProp(propName(node.name))) {
      const value = node.initializer;
      if (value !== undefined && ts.isStringLiteral(value)) {
        if (hasWords(value.text) && !isToken(value.text)) report(node, value.text);
      } else if (value !== undefined && ts.isJsxExpression(value) && value.expression) {
        reportLiterals(value.expression, true);
      }
    } else if (ts.isPropertyAssignment(node) && isCopyKey(propName(node.name))) {
      if (!isDeveloperText(node)) reportLiterals(node.initializer, true);
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      COUNTED_UNIT.test(node.text)
    ) {
      if (!isDeveloperText(node)) report(node, node.text);
    } else if (
      ts.isTemplateExpression(node) &&
      node.templateSpans.some(span => UNIT_AFTER_VALUE.test(span.literal.text))
    ) {
      if (!isDeveloperText(node)) report(node, literalParts(node)[0]?.text ?? '');
    } else if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      node.initializer !== undefined
    ) {
      // `const title = edit ? 'Edit offer' : 'New offer'`, `reason = 'Authenticate'`
      reportCopyLike(node.initializer);
    } else if (isAssignment(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) reportAppended(node.right);
      else reportCopyLike(node.right);
    } else if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      // `name ?? 'Location'` wherever it is; one already read above is not counted twice.
      reportCopyLike(node.right);
    } else if (ts.isReturnStatement(node) && node.expression !== undefined) {
      // `return busy ? 'Please wait' : 'Try again';`
      reportCopyLike(node.expression);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      reportCopyLike(node.body);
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
const BACKLOG: Readonly<Record<string, number>> = {};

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
    ['a counted unit under any key', `const EARN = [{ key: 'bag', points: '+10 pts' }];`],
    ['a counted unit built from a value', `const EARN = [{ key: 'bag', points: \`+\${n} pts\` }];`],
    ['a one-letter unit after a value', `const eta = \`\${hours} h\`;`],
    ['a one-letter unit after a number', `const WALK = [{ key: 'walk', distance: '5 m' }];`],
    ['hand-made plural', `<Text>\n  {n} {n === 1 ? 'offer' : 'offers'}\n</Text>`],
    ['capitalised hand-made plural', `<Text>{n === 1 ? 'Bag' : 'Bags'}</Text>`],
    ['suffix plural', `const s = \`\${n} day\${n !== 1 ? 's' : ''}\`;`],
    ['plural key picked by hand', `t(star > 1 ? 'a.starPlural' : 'a.star', { count: star })`],
    [
      'plural call picked by hand',
      `<Text>{n === 1 ? t('a.one', { count: n }) : t('a.many', { count: n })}</Text>`,
    ],
    [
      'copy returned from a function',
      `function hint(busy) {\n  return busy\n    ? 'Please wait'\n    : 'Try again';\n}`,
    ],
    ['copy returned from an arrow', `const label = (n: number) => 'Sold out';`],
    ['an alert helper title', `showErrorAlert('Verification Failed', message);`],
    ['a marker with no reason', `// i18n-exempt:\nconst title = 'Edit offer';`],
    [
      'copy in a ternary assigned to a variable',
      `const title = isEdit\n  ? 'Edit offer'\n  : 'New offer';`,
    ],
    ['template in a prop named like copy', `<Dialog confirmText={\`Delete \${n} items\`} />`],
    ['quoted literal in a prop named like copy', `<Dialog confirmText={'Delete all'} />`],
    ['a back title in navigation options', `const options = { headerBackTitle: 'Back' };`],
    ['a cancel label in a native prompt', `prompt({ title: t('a.b'), cancel: 'Cancel' });`],
    ['an English default parameter', `function ask(reason = 'Authenticate to continue') {}`],
    ['an English fallback', `const items = places.map(p => p.name ?? 'Location');`],
    [
      'an English fallback in a variable',
      `const name = offer.establishment?.name ?? 'Establishment';`,
    ],
    ['a clause appended', `label += ', sold out';\nlabel += \`, Rated \${r}\`;`],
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
    ['a style built from a value', `const move = \`translate(\${x}px)\`;`],
    ['values joined by a space', `const key = \`\${a} \${b}\`;`],
    ['a path built from a value', `const url = \`\${base}/offers/\${id}\`;`],
    ['a logged value and a word', `Logger.info(\`\${n} items flushed\`);`],
    [
      'an error subclass message',
      `class E extends Error {\n  constructor(op: string) {\n    super(\`Storage \${op} failed\`);\n  }\n}`,
    ],
    ['a header value', `headers.Authorization = \`Bearer \${token}\`;`],
    ['a thrown error', `throw new Error('Token refresh failed');`],
    ['a logged fallback', `Logger.warn('Refresh failed', { reason: reason ?? 'Unknown' });`],
    ['a storage key', `const STORAGE_KEY = '@foodwaste/theme';`],
    ['a translated fallback', `const name = offer.name ?? t('offers.unnamed');`],
    ['a style value in a variable', `const weight = bold ? 'bold' : 'normal';`],
    ['an http method', `const method = body ? 'POST' : 'GET';`],
    ['a component display name', `Avatar.displayName = 'Avatar';`],
    ['an icon family default', `<Icon family={iconFamily ?? 'Ionicons'} />`],
    [
      'a route picked by state',
      `<Stack.Navigator initialRouteName={seen ? 'Login' : 'Welcome'} />`,
    ],
    [
      'a language named in itself',
      `const L = { fr: { labelKey: 'a.b', nativeLabel: 'Français' } };`,
    ],
    ['a dev-only preview', `{__DEV__ && <Modal firstName={name || 'Salem'} />}`],
    ['dev-only code', `if (__DEV__) {\n  label = 'Debug build';\n}`],
    [
      'a marked constant',
      `// i18n-exempt: sent to the server, read by merchants\nconst REASON = 'Cancelled by the customer';`,
    ],
    [
      'a marked function',
      `/** i18n-exempt: written for logs */\nfunction f() {\n  return 'Authentication failed';\n}`,
    ],
    [
      'an analytics property',
      `SafeAnalytics.track('failed', { error_message: e ?? 'Unknown error' });`,
    ],
    [
      'a rate-limited log',
      `logErrorRateLimited('Refresh failed', { error: e ?? 'Unknown error' });`,
    ],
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
