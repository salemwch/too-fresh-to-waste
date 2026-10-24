/**
 * Every Bull job the backend queues has a processor that handles it.
 *
 * A job added to a queue no `@Processor` consumes waits in Redis forever: no
 * `removeOnComplete` / `removeOnFail` ever applies to it. A job whose name no
 * `@Process` on that queue's processor handles fails ("Missing process
 * handler"), is retried, and churns the failed set. Both cost Redis memory on
 * every event and do nothing, and the review listener had been doing both
 * since it was written: its notification jobs went to a queue with no
 * processor at all.
 *
 * The scan reads `src/` (not tests): `@InjectQueue(Q) private readonly q` gives
 * the producer's queue; `this.q.add(name, ...)` the job (`__default__` when
 * the first argument is the data); `@Processor(Q)` with `@Process(name)` /
 * `@Process({ name })` / `@Process()` the handlers. Names given as constants
 * are resolved from `export const NAME = 'value'` anywhere in `src/`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as ts from 'typescript';

const SRC = join(__dirname, '..', '..', '..');
const DEFAULT_JOB = '__default__';

interface Found {
  produced: Array<{ queue: string; job: string; at: string }>;
  handled: Set<string>;
  unresolved: string[];
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__' && entry !== 'node_modules') {
        sourceFiles(full, out);
      }
      continue;
    }
    if (entry.endsWith('.ts') && !/\.(spec|test|d)\.ts$/u.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function parse(file: string, source = readFileSync(file, 'utf8')): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
}

/** `export const NAME = 'value'` across the files. */
function stringConstants(files: ts.SourceFile[]): Map<string, string> {
  const constants = new Map<string, string>();
  for (const file of files) {
    file.forEachChild(node => {
      if (!ts.isVariableStatement(node)) {
        return;
      }
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          ts.isStringLiteral(decl.initializer)
        ) {
          constants.set(decl.name.text, decl.initializer.text);
        }
      }
    });
  }
  return constants;
}

function decoratorsOf(node: ts.Node): ts.Decorator[] {
  return ts.canHaveDecorators(node) ? [...(ts.getDecorators(node) ?? [])] : [];
}

function decoratorCall(decorator: ts.Decorator, name: string): ts.CallExpression | undefined {
  const call = decorator.expression;
  return ts.isCallExpression(call) && call.expression.getText() === name ? call : undefined;
}

function scan(files: ts.SourceFile[], constants: Map<string, string>): Found {
  const found: Found = { produced: [], handled: new Set(), unresolved: [] };
  const at = (node: ts.Node): string => {
    const file = node.getSourceFile();
    const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    return `${file.fileName
      .slice(SRC.length + 1)
      .split('\\')
      .join('/')}:${line}`;
  };
  const resolve = (expr: ts.Expression | undefined, node: ts.Node): string | undefined => {
    if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))) {
      return expr.text;
    }
    if (expr && ts.isIdentifier(expr) && constants.has(expr.text)) {
      return constants.get(expr.text);
    }
    found.unresolved.push(`${at(node)}: ${expr?.getText() ?? '(none)'}`);
    return undefined;
  };

  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node)) {
        // Consumers: @Processor(Q) and its @Process handlers.
        const processor = decoratorsOf(node)
          .map(d => decoratorCall(d, 'Processor'))
          .find(Boolean);
        if (processor) {
          const queue = resolve(processor.arguments[0], processor);
          for (const member of node.members) {
            for (const d of decoratorsOf(member)) {
              const process = decoratorCall(d, 'Process');
              if (!process || queue === undefined) {
                continue;
              }
              const arg = process.arguments[0];
              let job: string | undefined = DEFAULT_JOB;
              if (arg && ts.isObjectLiteralExpression(arg)) {
                const nameProp = arg.properties.find(
                  p => ts.isPropertyAssignment(p) && p.name.getText() === 'name',
                );
                if (nameProp && ts.isPropertyAssignment(nameProp)) {
                  job = resolve(nameProp.initializer, process);
                }
              } else if (arg) {
                job = resolve(arg, process);
              }
              if (job !== undefined) {
                found.handled.add(`${queue} ${job}`);
              }
            }
          }
        }

        // Producers: @InjectQueue(Q) constructor parameters, then this.<param>.add(...).
        const queues = new Map<string, string>();
        for (const member of node.members) {
          if (!ts.isConstructorDeclaration(member)) {
            continue;
          }
          for (const param of member.parameters) {
            const inject = decoratorsOf(param)
              .map(d => decoratorCall(d, 'InjectQueue'))
              .find(Boolean);
            if (!inject || !ts.isIdentifier(param.name)) {
              continue;
            }
            const queue = resolve(inject.arguments[0], inject);
            if (queue !== undefined) {
              queues.set(param.name.text, queue);
            }
          }
        }
        const visitCalls = (inner: ts.Node): void => {
          if (
            ts.isCallExpression(inner) &&
            ts.isPropertyAccessExpression(inner.expression) &&
            ['add', 'addBulk'].includes(inner.expression.name.text) &&
            ts.isPropertyAccessExpression(inner.expression.expression) &&
            inner.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
          ) {
            const queue = queues.get(inner.expression.expression.name.text);
            if (queue !== undefined) {
              if (inner.expression.name.text === 'addBulk') {
                found.unresolved.push(`${at(inner)}: addBulk is not read by this scan`);
              } else {
                const first = inner.arguments[0];
                const job =
                  first && !ts.isObjectLiteralExpression(first) && !ts.isIdentifier(first)
                    ? resolve(first, inner)
                    : first && ts.isIdentifier(first) && constants.has(first.text)
                      ? constants.get(first.text)
                      : DEFAULT_JOB;
                if (job !== undefined) {
                  found.produced.push({ queue, job, at: at(inner) });
                }
              }
            }
          }
          ts.forEachChild(inner, visitCalls);
        };
        if (queues.size > 0) {
          node.members.forEach(visitCalls);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

function unhandled(found: Found): string[] {
  return found.produced
    .filter(p => !found.handled.has(`${p.queue} ${p.job}`))
    .map(p => `${p.at}: '${p.job}' on queue '${p.queue}'`);
}

describe('the queue scan', () => {
  const run = (source: string): Found => {
    const files = [parse(join(SRC, 'fixture.ts'), source)];
    return scan(files, stringConstants(files));
  };

  it('sees a job no processor handles, by name and by queue', () => {
    const found = run(`
      export const Q = 'reports';
      @Processor(Q) class P { @Process({ name: 'build' }) a() {} @Process('send') b() {} }
      class S {
        constructor(@InjectQueue(Q) private readonly q: Queue, @InjectQueue('orphan') private readonly o: Queue) {}
        go() { this.q.add('build', {}); this.q.add('send', {}); this.q.add('missing', {}); this.o.add('x', {}); this.q.add({ data: 1 }); }
      }`);
    expect(unhandled(found)).toEqual([
      "fixture.ts:6: 'missing' on queue 'reports'",
      "fixture.ts:6: 'x' on queue 'orphan'",
      "fixture.ts:6: '__default__' on queue 'reports'",
    ]);
  });

  it('accepts an unnamed job when the processor has an unnamed @Process', () => {
    const found = run(`
      @Processor('q') class P { @Process() a() {} }
      class S { constructor(@InjectQueue('q') private readonly q: Queue) {} go() { this.q.add({ a: 1 }); } }`);
    expect(unhandled(found)).toEqual([]);
  });
});

describe('every job the backend queues', () => {
  const files = sourceFiles(SRC).map(f => parse(f));
  const found = scan(files, stringConstants(files));

  it('reads producers and processors, so it cannot pass vacuously', () => {
    // Producers known to exist, rather than a count: a scan that stops seeing
    // them fails here, and a new producer needs no number bumped.
    const produced = new Set(found.produced.map(p => `${p.queue} ${p.job}`));
    for (const known of [
      'donations post-donation',
      'driver-delivery-timeouts auto-unassign-stale-delivery',
      'notifications send-notification',
      'pickup-reminders send-2h-reminder',
    ]) {
      expect(produced).toContain(known);
      expect(found.handled).toContain(known);
    }
  });

  it('resolves every queue and job name it meets', () => {
    expect(found.unresolved).toEqual([]);
  });

  it('has a processor that handles it', () => {
    expect(unhandled(found)).toEqual([]);
  });
});
