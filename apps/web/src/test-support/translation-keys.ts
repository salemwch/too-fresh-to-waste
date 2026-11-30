/**
 * Every translation key the source reads, resolved to its full message path.
 *
 * Parses `src/` with the TypeScript compiler and follows each translator to the
 * namespace it was created with, the way next-intl resolves it at runtime:
 *
 * - `const t = useTranslations('ns')` / `useTranslations()` (keys are then
 *   full paths), and `await getTranslations('ns')` or
 *   `getTranslations({ locale, namespace: 'ns' })`.
 * - Calls `t('key')`, `t.rich`, `t.markup`, `t.raw` and `t.has`.
 * - A translator handed to a function or component in the same file
 *   (`<Tab t={t} />`, `getCountdown(cycle, t)`) is followed to every call
 *   site; a key read through it must exist under each namespace it receives.
 *
 * Names are resolved by the checker, not by spelling, so two components in
 * one file with their own `t` each keep their own namespace, and a shadowed
 * `t` is never confused with another.
 *
 * A key is checked when it is a string literal, or when every value it can
 * take is known from the code: a conditional between literals, or a template
 * whose interpolations have a finite literal type (`as 'gold' | 'silver'`, a
 * local union). Anything else (a variable of a wide type, a prop) is counted
 * as dynamic and skipped. A computed key the code guards itself with
 * `t.has(sameKey)` is counted separately.
 *
 * The program is built with no lib and no module resolution: each file is
 * analysed on its own, which is all name resolution needs, and it builds in
 * about two seconds instead of fifteen. Types from other files are therefore
 * unknown, which can only make a key dynamic, never check a wrong one.
 *
 * Used by src/__tests__/i18n/used-keys.test.ts.
 */
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import ts from 'typescript';

type CallKind = 'call' | 'rich' | 'markup' | 'raw' | 'has';

export interface KeyUse {
  /** Path relative to the scanned root, `/`-separated. */
  file: string;
  line: number;
  /** The full message path, namespace included. */
  path: string;
  kind: CallKind;
  /** True when the key was computed from a conditional, template or literal type. */
  derived: boolean;
}

interface Site {
  file: string;
  line: number;
  text: string;
}

export interface KeyScan {
  files: number;
  /** `useTranslations` / `getTranslations` calls whose namespace is known. */
  translators: number;
  /**
   * Translators whose namespace cannot be known here: a computed namespace, or
   * a translator parameter whose callers live in another file. Their keys are
   * not checked.
   */
  unresolvedTranslators: Site[];
  uses: KeyUse[];
  /** Keys computed at runtime from values of unknown type. */
  dynamicKeys: Site[];
  /** Computed keys the code guards itself with `t.has(sameKey)`. */
  guardedKeys: Site[];
}

export interface MissingKey {
  file: string;
  line: number;
  path: string;
  locales: string[];
}

const TRANSLATOR_MODULES = new Set(['next-intl', 'next-intl/server', 'use-intl']);
const FACTORIES = new Set(['useTranslations', 'getTranslations']);
const METHODS = new Set<string>(['rich', 'markup', 'raw', 'has']);
/** Above this many combinations a template is treated as dynamic. */
const MAX_EXPANSION = 64;
/** How many functions deep a translator passed as an argument is followed. */
const MAX_DEPTH = 6;

/** `origin` is where an unresolved namespace comes from, so each is reported once. */
type Translator =
  { kind: 'translator'; namespaces: string[] } | { kind: 'unresolved'; origin: ts.Node };

/**
 * Source files under `root`, without tests, declarations or test helpers.
 * `extensions` widens it past TypeScript (messages, posts, `public/` text).
 */
export function sourceFilesUnder(root: string, extensions: RegExp = /\.tsx?$/): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'test-support'
        ? []
        : sourceFilesUnder(path, extensions);
    }
    if (!extensions.test(entry.name)) return [];
    if (entry.name.endsWith('.d.ts') || /\.(test|spec)\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

const COMPILER_OPTIONS: ts.CompilerOptions = {
  noLib: true,
  noResolve: true,
  types: [],
  jsx: ts.JsxEmit.Preserve,
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.ESNext,
};

/** Scans files on disk; paths in the result are relative to `root`. */
export function scanFiles(root: string, files: string[]): KeyScan {
  const program = ts.createProgram(files, COMPILER_OPTIONS);
  return scanProgram(program, root, files);
}

/** Scans in-memory sources, `{ 'a.tsx': 'source' }`: the suite's own fixtures. */
export function scanSources(sources: Record<string, string>): KeyScan {
  const root = '/virtual';
  const byPath = new Map(Object.entries(sources).map(([name, text]) => [`${root}/${name}`, text]));
  const host = ts.createCompilerHost(COMPILER_OPTIONS);
  host.getSourceFile = (fileName, languageVersion) => {
    const text = byPath.get(fileName);
    return text === undefined
      ? undefined
      : ts.createSourceFile(fileName, text, languageVersion, true);
  };
  host.fileExists = fileName => byPath.has(fileName);
  host.readFile = fileName => byPath.get(fileName);
  const files = [...byPath.keys()];
  const program = ts.createProgram(files, COMPILER_OPTIONS, host);
  return scanProgram(program, root, files);
}

function scanProgram(program: ts.Program, root: string, files: string[]): KeyScan {
  const checker = program.getTypeChecker();
  const scan: KeyScan = {
    files: 0,
    translators: 0,
    unresolvedTranslators: [],
    uses: [],
    dynamicKeys: [],
    guardedKeys: [],
  };
  for (const fileName of files) {
    const sourceFile = program.getSourceFile(fileName);
    if (!sourceFile) continue;
    scan.files += 1;
    new FileScanner(sourceFile, checker, relative(root, fileName).split(sep).join('/'), scan).run();
  }
  return scan;
}

/**
 * A parameter typed as a bare translate function, `(key: string, ...) =>
 * string`, rather than as next-intl's translator. It is one all the same, and
 * its namespace comes from whoever passes it in, often from another file.
 */
const STRUCTURAL_TRANSLATOR = /^\(\s*\w+\??\s*:\s*string\b.*\)\s*=>\s*string$/;

/** Strips wrappers that do not change a value: parentheses, `!`, `await`, `satisfies`. */
function unwrapValue(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAwaitExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** As `unwrapValue`, and type assertions too: `t as Translator` is still `t`. */
function unwrapTranslator(expression: ts.Expression): ts.Expression {
  let current = unwrapValue(expression);
  while (ts.isAsExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = unwrapValue(current.expression);
  }
  return current;
}

function hasExportModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(m => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

class FileScanner {
  private readonly factorySymbols = new Set<ts.Symbol>();
  private readonly cache = new Map<ts.Node, Translator | null>();
  private readonly resolving = new Set<ts.Node>();
  private readonly reported = new Set<ts.Node>();

  constructor(
    private readonly sourceFile: ts.SourceFile,
    private readonly checker: ts.TypeChecker,
    private readonly file: string,
    private readonly scan: KeyScan,
  ) {}

  run(): void {
    for (const statement of this.sourceFile.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!ts.isStringLiteral(specifier) || !TRANSLATOR_MODULES.has(specifier.text)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        if (!FACTORIES.has((element.propertyName ?? element.name).text)) continue;
        const symbol = this.checker.getSymbolAtLocation(element.name);
        if (symbol) this.factorySymbols.add(symbol);
      }
    }
    // Every file, not only those importing next-intl: a helper handed `t` as a
    // bare function (lib/, a component taking it as a prop) imports nothing.
    this.visit(this.sourceFile);
  }

  // ─── Reporting ─────────────────────────────────────────────────────────────

  private line(node: ts.Node): number {
    return this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile)).line + 1;
  }

  private site(node: ts.Node): Site {
    return {
      file: this.file,
      line: this.line(node),
      text: node.getText(this.sourceFile).replace(/\s+/g, ' ').slice(0, 120),
    };
  }

  private reportUnresolved(node: ts.Node): void {
    if (this.reported.has(node)) return;
    this.reported.add(node);
    this.scan.unresolvedTranslators.push(this.site(node));
  }

  // ─── Symbols ───────────────────────────────────────────────────────────────

  private symbolOf(node: ts.Node): ts.Symbol | undefined {
    if (ts.isShorthandPropertyAssignment(node)) {
      return this.checker.getShorthandAssignmentValueSymbol(node);
    }
    return this.checker.getSymbolAtLocation(node);
  }

  private declarationOf(node: ts.Node): ts.Declaration | undefined {
    const symbol = this.symbolOf(node);
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  }

  private isFactoryCall(node: ts.Node): node is ts.CallExpression {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false;
    const symbol = this.symbolOf(node.expression);
    return symbol !== undefined && this.factorySymbols.has(symbol);
  }

  // ─── Values ────────────────────────────────────────────────────────────────

  /** Every string the expression can evaluate to, or null when that is not knowable here. */
  private candidates(expression: ts.Expression): string[] | null {
    const node = unwrapValue(expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isNumericLiteral(node)) return [node.text];
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      // `x as 'gold' | 'silver'` states the values; `'gold' as const` keeps its own.
      const asserted = literalValuesOfType(this.checker.getTypeAtLocation(node));
      return asserted ?? this.candidates(node.expression);
    }
    if (ts.isConditionalExpression(node)) {
      const whenTrue = this.candidates(node.whenTrue);
      const whenFalse = this.candidates(node.whenFalse);
      return whenTrue && whenFalse ? [...new Set([...whenTrue, ...whenFalse])] : null;
    }
    if (ts.isTemplateExpression(node)) {
      let results = [node.head.text];
      for (const span of node.templateSpans) {
        const values = this.candidates(span.expression);
        if (!values || values.length * results.length > MAX_EXPANSION) return null;
        results = results.flatMap(prefix =>
          values.map(value => prefix + value + span.literal.text),
        );
      }
      return results;
    }
    return literalValuesOfType(this.checker.getTypeAtLocation(node));
  }

  // ─── Translators ───────────────────────────────────────────────────────────

  private namespacesOfFactoryCall(call: ts.CallExpression): Translator {
    const [argument] = call.arguments;
    if (!argument) return { kind: 'translator', namespaces: [''] };
    const node = unwrapValue(argument);
    let namespace: ts.Expression = node;
    if (ts.isObjectLiteralExpression(node)) {
      const property = node.properties.find(
        p => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'namespace',
      );
      if (!property) return { kind: 'translator', namespaces: [''] };
      if (!ts.isPropertyAssignment(property)) return { kind: 'unresolved', origin: call };
      namespace = property.initializer;
    }
    const values = this.candidates(namespace);
    return values
      ? { kind: 'translator', namespaces: values }
      : { kind: 'unresolved', origin: call };
  }

  /** The namespaces a translator expression carries; null when it is not a translator. */
  private resolveExpression(expression: ts.Expression, depth: number): Translator | null {
    const node = unwrapTranslator(expression);
    if (this.isFactoryCall(node)) return this.namespacesOfFactoryCall(node);
    if (!ts.isIdentifier(node)) return null;
    const declaration = this.declarationOf(node);
    return declaration ? this.resolveDeclaration(declaration, depth) : null;
  }

  private resolveDeclaration(declaration: ts.Node, depth: number): Translator | null {
    const cached = this.cache.get(declaration);
    if (cached !== undefined) return cached;
    if (this.resolving.has(declaration) || depth > MAX_DEPTH) return null;
    this.resolving.add(declaration);

    let result: Translator | null = null;
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.initializer
    ) {
      result = this.resolveExpression(declaration.initializer, depth);
    } else if (ts.isParameter(declaration) || ts.isBindingElement(declaration)) {
      result = this.resolveParameter(declaration, depth);
    }

    this.resolving.delete(declaration);
    this.cache.set(declaration, result);
    return result;
  }

  /**
   * A parameter is a translator when what every caller in this file passes in
   * its place is one. Callers in other files cannot be seen, so an exported
   * function, or one passed around as a value, is reported as unresolved when
   * the parameter is declared as a translator, and ignored otherwise.
   */
  private resolveParameter(
    declaration: ts.ParameterDeclaration | ts.BindingElement,
    depth: number,
  ): Translator | null {
    let parameter: ts.ParameterDeclaration;
    let property: string | null = null;
    if (ts.isBindingElement(declaration)) {
      const pattern = declaration.parent;
      if (!ts.isObjectBindingPattern(pattern) || !ts.isParameter(pattern.parent)) return null;
      const name = declaration.propertyName ?? declaration.name;
      if (!ts.isIdentifier(name)) return null;
      parameter = pattern.parent;
      property = name.text;
    } else {
      if (!ts.isIdentifier(declaration.name)) return null;
      parameter = declaration;
    }

    const declaredType = this.declaredTypeText(parameter, property).replace(/\s+/g, ' ').trim();
    const declaredAsTranslator =
      /\b(useTranslations|getTranslations)\b/.test(declaredType) ||
      STRUCTURAL_TRANSLATOR.test(declaredType);
    const unknown: Translator | null = declaredAsTranslator
      ? { kind: 'unresolved', origin: declaration }
      : null;

    const fn = parameter.parent;
    if (!ts.isFunctionLike(fn)) return unknown;
    const nameNode = functionNameNode(fn);
    if (!nameNode || isExported(fn, nameNode)) return unknown;
    const fnSymbol = this.checker.getSymbolAtLocation(nameNode);
    if (!fnSymbol) return unknown;
    const index = fn.parameters.indexOf(parameter);

    const passed: ts.Expression[] = [];
    let untraceable = false;
    const find = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) &&
        node !== nameNode &&
        this.checker.getSymbolAtLocation(node) === fnSymbol
      ) {
        const argument = argumentAt(node, index, property);
        if (argument === 'export') untraceable = true;
        else if (argument === null) untraceable = true;
        else if (argument !== 'not-a-use') passed.push(argument);
      }
      ts.forEachChild(node, find);
    };
    find(this.sourceFile);

    if (untraceable || passed.length === 0) return unknown;
    const namespaces = new Set<string>();
    for (const argument of passed) {
      const resolved = this.resolveExpression(argument, depth + 1);
      if (resolved === null) return unknown;
      if (resolved.kind === 'unresolved') return resolved;
      for (const namespace of resolved.namespaces) namespaces.add(namespace);
    }
    return { kind: 'translator', namespaces: [...namespaces] };
  }

  /**
   * The declared type of a parameter (or of one destructured property of it),
   * as written. A local interface or type alias is followed one level.
   */
  private declaredTypeText(parameter: ts.ParameterDeclaration, property: string | null): string {
    const typeNode = parameter.type;
    if (!typeNode) return '';
    if (property === null) return typeNode.getText(this.sourceFile);

    let members: ts.NodeArray<ts.TypeElement> | undefined;
    if (ts.isTypeLiteralNode(typeNode)) members = typeNode.members;
    else if (ts.isTypeReferenceNode(typeNode)) {
      const declaration = this.checker.getSymbolAtLocation(typeNode.typeName)?.declarations?.[0];
      if (declaration && ts.isInterfaceDeclaration(declaration)) members = declaration.members;
      if (
        declaration &&
        ts.isTypeAliasDeclaration(declaration) &&
        ts.isTypeLiteralNode(declaration.type)
      ) {
        members = declaration.type.members;
      }
    }
    const member = members?.find(
      m => m.name !== undefined && ts.isIdentifier(m.name) && m.name.text === property,
    );
    // The member's type alone (`(key: string) => string`), not `t: ...;`.
    const memberType = member && ts.isPropertySignature(member) ? member.type : undefined;
    return (memberType ?? member ?? typeNode).getText(this.sourceFile);
  }

  // ─── Calls ─────────────────────────────────────────────────────────────────

  /** Whether a computed key sits behind `t.has(sameKey)` in a condition. */
  private isGuarded(call: ts.CallExpression, keyText: string): boolean {
    const guard = `.has(${keyText})`;
    const text = (node: ts.Node) => node.getText(this.sourceFile);
    for (let node: ts.Node = call; node.parent && !ts.isFunctionLike(node); node = node.parent) {
      const parent = node.parent;
      if (ts.isConditionalExpression(parent) && parent.whenTrue === node) {
        if (text(parent.condition).includes(guard)) return true;
      }
      if (ts.isIfStatement(parent) && parent.thenStatement === node) {
        if (text(parent.expression).includes(guard)) return true;
      }
      if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.right === node &&
        text(parent.left).includes(guard)
      ) {
        return true;
      }
    }
    return false;
  }

  /** A factory call must be bound to a name or called at once; anything else hides its keys. */
  private recordFactoryCall(call: ts.CallExpression): void {
    let holder: ts.Node = call.parent;
    while (
      ts.isParenthesizedExpression(holder) ||
      ts.isAwaitExpression(holder) ||
      ts.isAsExpression(holder) ||
      ts.isNonNullExpression(holder) ||
      ts.isSatisfiesExpression(holder)
    ) {
      holder = holder.parent;
    }
    const bound =
      (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) ||
      (ts.isCallExpression(holder) && unwrapTranslator(holder.expression) === call) ||
      (ts.isPropertyAccessExpression(holder) && METHODS.has(holder.name.text));
    const resolved = this.namespacesOfFactoryCall(call);
    if (bound && resolved.kind === 'translator') this.scan.translators += 1;
    else this.reportUnresolved(resolved.kind === 'unresolved' ? resolved.origin : call);
  }

  private recordCall(call: ts.CallExpression): void {
    const callee = call.expression;
    let translator: ts.Expression;
    let kind: CallKind = 'call';
    if (ts.isPropertyAccessExpression(callee) && METHODS.has(callee.name.text)) {
      translator = callee.expression;
      kind = callee.name.text as CallKind;
    } else {
      translator = callee;
    }

    const resolved = this.resolveExpression(translator, 0);
    if (!resolved) return;
    if (resolved.kind === 'unresolved') {
      this.reportUnresolved(resolved.origin);
      return;
    }

    const [argument] = call.arguments;
    if (!argument) return;
    const keyText = argument.getText(this.sourceFile);
    const literal = ts.isStringLiteralLike(unwrapValue(argument));
    const keys = this.candidates(argument);

    if (!literal && (kind === 'has' || this.isGuarded(call, keyText))) {
      // `t.has(\`x.${v}\`)` asks whether a computed key exists, and a key it
      // guards may be absent by design.
      this.scan.guardedKeys.push(this.site(argument));
      return;
    }
    if (keys === null) {
      this.scan.dynamicKeys.push(this.site(argument));
      return;
    }
    for (const namespace of resolved.namespaces) {
      for (const key of keys) {
        this.scan.uses.push({
          file: this.file,
          line: this.line(argument),
          path: namespace ? `${namespace}.${key}` : key,
          kind,
          derived: !literal,
        });
      }
    }
  }

  private visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      if (this.isFactoryCall(node)) this.recordFactoryCall(node);
      else this.recordCall(node);
    }
    ts.forEachChild(node, child => this.visit(child));
  }
}

/** String values of a finite literal type, or null. */
function literalValuesOfType(type: ts.Type): string[] | null {
  const members = type.isUnion() ? type.types : [type];
  const values: string[] = [];
  for (const member of members) {
    if (member.isStringLiteral()) values.push(member.value);
    else if (member.isNumberLiteral()) values.push(String(member.value));
    else if (member.flags & ts.TypeFlags.BooleanLiteral) {
      values.push((member as ts.Type & { intrinsicName: string }).intrinsicName);
    } else return null;
  }
  return values.length > 0 ? values : null;
}

/** The name callers use for a function: its own, or the variable it is assigned to. */
function functionNameNode(fn: ts.SignatureDeclaration): ts.Identifier | null {
  if (ts.isFunctionDeclaration(fn)) return fn.name ?? null;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  let holder: ts.Node = fn.parent;
  // `const Row = memo(function Row(...) {...})`
  if (ts.isCallExpression(holder) && holder.arguments.some(a => a === fn)) holder = holder.parent;
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name;
  return null;
}

/** Whether code in another file can call the function. */
function isExported(fn: ts.SignatureDeclaration, nameNode: ts.Identifier): boolean {
  if (ts.isFunctionDeclaration(fn)) return hasExportModifier(fn);
  const statement = nameNode.parent.parent?.parent;
  return (
    statement !== undefined && ts.isVariableStatement(statement) && hasExportModifier(statement)
  );
}

/**
 * What one use of a function's name passes for a parameter: the argument
 * expression; 'not-a-use' for a closing JSX tag or a type position; 'export'
 * when the name is re-exported; null when the use cannot be traced (passed as
 * a value, spread props, a missing argument).
 */
function argumentAt(
  reference: ts.Identifier,
  index: number,
  property: string | null,
): ts.Expression | 'not-a-use' | 'export' | null {
  const parent = reference.parent;
  if (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return 'export';
  if (ts.isTypeQueryNode(parent) || ts.isJsxClosingElement(parent)) return 'not-a-use';

  if (ts.isCallExpression(parent) && parent.expression === reference) {
    const argument = parent.arguments[index];
    if (!argument) return null;
    if (property === null) return argument;
    if (!ts.isObjectLiteralExpression(argument)) return null;
    for (const element of argument.properties) {
      if (ts.isShorthandPropertyAssignment(element) && element.name.text === property) {
        return element.name;
      }
      if (
        ts.isPropertyAssignment(element) &&
        ts.isIdentifier(element.name) &&
        element.name.text === property
      ) {
        return element.initializer;
      }
    }
    return null;
  }

  if (
    (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) &&
    parent.tagName === reference
  ) {
    if (index !== 0 || property === null) return null;
    let found: ts.Expression | null = null;
    for (const attribute of parent.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attribute)) return null;
      if (ts.isIdentifier(attribute.name) && attribute.name.text === property) {
        const initializer = attribute.initializer;
        if (initializer && ts.isJsxExpression(initializer) && initializer.expression) {
          found = initializer.expression;
        }
      }
    }
    return found;
  }

  return null;
}

/** Resolves `a.b.c` against a messages object. */
export function lookup(messages: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (acc, key) =>
        typeof acc === 'object' && acc !== null ? (acc as Record<string, unknown>)[key] : undefined,
      messages,
    );
}

/**
 * Whether a key resolves for one call. `t()`, `t.rich` and `t.markup` format a
 * message, so the path must end at a string (an ICU plural or select is one
 * string). `t.raw` returns whatever is there and `t.has` only asks, so any
 * value counts.
 */
export function resolves(messages: unknown, use: Pick<KeyUse, 'path' | 'kind'>): boolean {
  const value = lookup(messages, use.path);
  if (use.kind === 'raw' || use.kind === 'has') return value !== undefined;
  return typeof value === 'string';
}

/** Every use whose key does not resolve in at least one locale, one entry per site and key. */
export function missingKeys(scan: KeyScan, locales: Record<string, unknown>): MissingKey[] {
  const found = new Map<string, MissingKey>();
  for (const use of scan.uses) {
    const missingIn = Object.entries(locales)
      .filter(([, messages]) => !resolves(messages, use))
      .map(([locale]) => locale);
    const id = `${use.file}:${use.line}:${use.path}`;
    if (missingIn.length > 0 && !found.has(id)) {
      found.set(id, { file: use.file, line: use.line, path: use.path, locales: missingIn });
    }
  }
  return [...found.values()];
}

/** `file:line  path  (en, fr, ar)`, one line per finding. */
export function formatMissing(missing: MissingKey[]): string[] {
  return missing.map(m => `${m.file}:${m.line}  ${m.path}  (${m.locales.join(', ')})`);
}
