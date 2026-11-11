import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A file elsewhere in the monorepo (`apps/mobile/...`), for specs that check
 * the backend against another app's own files.
 *
 * Found by walking up to the workspace root (`pnpm-workspace.yaml`) rather
 * than by counting `../` from the spec: StrykerJS runs the specs from a copy
 * of the backend under `.stryker-tmp/`, where a fixed count lands nowhere.
 */
export function repoPath(...segments: string[]): string {
  let dir = __dirname;
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`No pnpm-workspace.yaml above ${__dirname}`);
    }
    dir = parent;
  }
  return join(dir, ...segments);
}
