/**
 * Imported first by every script test that runs git in a repository of its
 * own, so that git works in that repository and not in the one running the
 * tests.
 *
 * Git exports GIT_DIR and the other repository-local variables to its hooks
 * (githooks(5)); from a worktree, GIT_DIR names the worktree's git directory.
 * The pre-push hook runs `pnpm test:scripts`, so every git a test spawned in
 * its temporary repository acted on the real one instead ("pathspec 'main' did
 * not match"): 51 of 124 failed, and only on a push from a worktree.
 * `git rev-parse --local-env-vars` is git's own list of the variables to drop
 * before working in another repository.
 */
import { execFileSync } from 'node:child_process';

const local = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });

for (const name of local.split(/\r?\n/)) {
  if (name.trim()) delete process.env[name.trim()];
}
