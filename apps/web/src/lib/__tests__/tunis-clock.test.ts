import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';

import * as clock from '@/lib/tunis-clock';
import { CLOCK_CASES, runCases } from '@/test-support/tunis-clock-cases';

/**
 * The dashboard reads "today" and "now" on the Tunisia calendar, whatever zone
 * the browser is in. Jest pins every run to UTC (`global-setup-tz.js`), which
 * already differs from Tunis by an hour; the same table is then run in child
 * Node processes started under New York (behind, so often still on the day
 * before) and Tokyo (ahead, so often already on the next day).
 */

describe('the Tunis clock, in the Jest process (UTC)', () => {
  it('runs in a zone other than Tunis', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).not.toBe(clock.TUNIS_TIME_ZONE);
  });

  it.each(CLOCK_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(c.run(clock)).toEqual(c.expected);
  });

  it('defaults now to the current instant', () => {
    const before = clock.tunisNow(new Date());
    const read = clock.tunisNow();
    expect([before.day, clock.addDays(before.day, 1)]).toContain(read.day);
    expect(read.minutes).toBeGreaterThanOrEqual(0);
    expect(read.minutes).toBeLessThan(24 * 60);
  });
});

const SRC = join(__dirname, '..', '..');

/** A TypeScript file as CommonJS, to run in a plain Node child. */
function asCommonJs(path: string): string {
  return ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

/** Runs the case table under `zone` in a fresh Node process; returns its zone and results. */
function runUnder(zone: string): { zone: string; results: Record<string, unknown> } {
  const load = (code: string) =>
    `(() => { const module = { exports: {} }; new Function('module', 'exports', 'require', ${JSON.stringify(
      code,
    )})(module, module.exports, require); return module.exports; })()`;
  const script = `
    const clock = ${load(asCommonJs(join(SRC, 'lib', 'tunis-clock.ts')))};
    const cases = ${load(asCommonJs(join(SRC, 'test-support', 'tunis-clock-cases.ts')))};
    process.stdout.write(JSON.stringify({
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      results: cases.runCases(clock),
    }));
  `;
  const child = spawnSync(process.execPath, ['-'], {
    input: script,
    encoding: 'utf8',
    env: { ...process.env, TZ: zone },
    timeout: 30_000,
  });
  if (child.status !== 0) throw new Error(child.stderr || `exit ${String(child.status)}`);
  return JSON.parse(child.stdout) as { zone: string; results: Record<string, unknown> };
}

describe.each(['America/New_York', 'Asia/Tokyo'])('the Tunis clock under TZ=%s', zone => {
  let run: { zone: string; results: Record<string, unknown> };
  beforeAll(() => {
    run = runUnder(zone);
  });

  it('really ran in that zone', () => {
    expect(run.zone).toBe(zone);
  });

  it('gives every case the same answer as in UTC', () => {
    expect(run.results).toEqual(runCases(clock));
    for (const c of CLOCK_CASES) expect(run.results[c.name]).toEqual(c.expected);
  });
});
