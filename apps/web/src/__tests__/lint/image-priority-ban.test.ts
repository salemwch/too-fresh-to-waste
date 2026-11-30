/**
 * @jest-environment node
 *
 * The web ESLint config refuses `priority` on next/image (deprecated in Next
 * 16, and tsc does not fail on a deprecated prop). A `no-restricted-syntax`
 * selector is a string: a typo in it, or a later block that turns the rule off
 * for `src/`, leaves a rule that matches nothing and reports nothing, and lint
 * stays green. This lints the same component twice with the real config, once
 * with `priority` and once with `preload`, so the ban is seen firing.
 *
 * ESLint loads `eslint.config.mjs` with a dynamic `import()`, which Jest's CJS
 * runtime refuses ("invoked without --experimental-vm-modules"), so the lint
 * runs in a child Node process with ESLint's own `ESLint` class, as the CLI
 * does (spawned the same way as tunis-clock.test.ts).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const WEB_ROOT = join(__dirname, '..', '..', '..');
const CONFIG = join(WEB_ROOT, 'eslint.config.mjs');
/** Inside `src/`, where the selector applies; never written to disk. */
const FIXTURE_PATH = join(WEB_ROOT, 'src', 'components', 'image-priority-fixture.tsx');

const BAN = 'next/image `priority` is deprecated in Next 16.';

/** The same hero, differing only in how it asks to load first. */
const hero = (prop: 'priority' | 'preload') => `import Image from 'next/image';

export function Hero() {
  return <Image src='/images/hero-bg.jpg' alt='' width={1200} height={800} ${prop} />;
}
`;

interface LintMessage {
  ruleId: string | null;
  message: string;
  line: number;
}

/** Lints each snippet as FIXTURE_PATH with the web config; one message list per snippet. */
function lint(snippets: readonly string[]): LintMessage[][] {
  const script = `
import { ESLint } from 'eslint';
const eslint = new ESLint({ cwd: ${JSON.stringify(WEB_ROOT)}, overrideConfigFile: ${JSON.stringify(CONFIG)} });
const out = [];
for (const code of ${JSON.stringify(snippets)}) {
  const [result] = await eslint.lintText(code, { filePath: ${JSON.stringify(FIXTURE_PATH)} });
  out.push(result.messages.map(({ ruleId, message, line }) => ({ ruleId, message, line })));
}
process.stdout.write(JSON.stringify(out));
`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: script,
    cwd: WEB_ROOT,
    encoding: 'utf8',
    timeout: 90_000,
  });
  if (child.status !== 0) throw new Error(child.stderr || `eslint exited ${String(child.status)}`);
  return JSON.parse(child.stdout) as LintMessage[][];
}

describe('web ESLint config: next/image `priority`', () => {
  let withPriority: LintMessage[] = [];
  let withPreload: LintMessage[] = [];

  beforeAll(() => {
    [withPriority = [], withPreload = []] = lint([hero('priority'), hero('preload')]);
  }, 120_000);

  it('refuses `priority` on <Image>, on the line that carries it', () => {
    expect(withPriority).toEqual([
      expect.objectContaining({
        ruleId: 'no-restricted-syntax',
        message: expect.stringContaining(BAN),
        line: 4,
      }),
    ]);
  });

  it('accepts the same image with `preload`: nothing else in the snippet is reported', () => {
    // Empty, not merely "no ban": a parse error would also mean no ban.
    expect(withPreload).toEqual([]);
  });
});
