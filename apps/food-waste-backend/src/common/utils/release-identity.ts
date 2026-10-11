/**
 * Which build this process is, read from the default environment variables
 * Render sets on every service (https://render.com/docs/environment-variables).
 *
 * The API and the worker both start from `dist/main.js`, so one line logged at
 * boot identifies every instance of either service, and a deploy can be proven
 * complete only when every instance logging after it reports the intended
 * commit. `/health/liveness` reports the commit as well, so the release serving
 * traffic can be checked from outside without dashboard access.
 *
 * Only identifiers are read. Nothing here is a secret, and no other variable is
 * touched, so the result is safe to log and to return publicly.
 */

const UNKNOWN = 'unknown';
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const MAX_VALUE_LENGTH = 120;

export interface ReleaseIdentity {
  /** Full 40-character git SHA, or `unknown` when absent or malformed. */
  commit: string;
  repo: string;
  branch: string;
  service: string;
  instance: string;
  processRole: string;
}

/**
 * Environment values are written into a single log line, so anything outside a
 * conservative identifier alphabet is replaced. A value carrying a newline must
 * not be able to forge a second log entry.
 */
function identifier(value: string | undefined): string {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') {
    return UNKNOWN;
  }
  return trimmed.replace(/[^A-Za-z0-9._/:-]/g, '_').slice(0, MAX_VALUE_LENGTH);
}

export function getReleaseIdentity(env: NodeJS.ProcessEnv = process.env): ReleaseIdentity {
  const commit = (env['RENDER_GIT_COMMIT'] ?? '').trim().toLowerCase();
  return {
    commit: COMMIT_SHA.test(commit) ? commit : UNKNOWN,
    repo: identifier(env['RENDER_GIT_REPO_SLUG']),
    branch: identifier(env['RENDER_GIT_BRANCH']),
    service: identifier(env['RENDER_SERVICE_NAME']),
    instance: identifier(env['RENDER_INSTANCE_ID']),
    processRole: identifier(env['PROCESS_ROLE']),
  };
}

export function formatReleaseIdentity(identity: ReleaseIdentity, pid: number): string {
  return (
    `release commit=${identity.commit} repo=${identity.repo} branch=${identity.branch} ` +
    `service=${identity.service} instance=${identity.instance} role=${identity.processRole} pid=${pid}`
  );
}
