/**
 * Bull keeps queued and delayed jobs as ordinary Redis keys. Under any policy
 * but `noeviction`, a Redis that reaches its memory limit deletes some of them
 * silently: jobs vanish and nothing reports it. Bull's guide asks for
 * `noeviction` (https://docs.bullmq.io/guide/going-to-production#max-memory-policy;
 * the same holds for Bull 4). Deadlines no longer depend on it
 * (.claude/work/durable-deadlines.md), but notification retries do.
 *
 * Read from `INFO memory`, which managed services allow where they block
 * `CONFIG GET`.
 */
export const REQUIRED_EVICTION_POLICY = 'noeviction';

/** The maxmemory_policy line of an `INFO memory` reply, or undefined if absent. */
export function parseEvictionPolicy(info: string): string | undefined {
  const match = /^maxmemory_policy:(\S+)\s*$/m.exec(info);
  return match?.[1];
}

export type EvictionPolicyCheck =
  | { status: 'ok'; policy: string }
  | { status: 'unsafe'; policy: string }
  | { status: 'unknown'; reason: string };

/** What `INFO memory` says about the policy; never throws. */
export async function checkEvictionPolicy(
  info: () => Promise<string>,
): Promise<EvictionPolicyCheck> {
  let reply: string;
  try {
    reply = await info();
  } catch (error) {
    return { status: 'unknown', reason: error instanceof Error ? error.message : String(error) };
  }
  const policy = parseEvictionPolicy(reply);
  if (policy === undefined) {
    return { status: 'unknown', reason: 'INFO memory has no maxmemory_policy' };
  }
  return policy === REQUIRED_EVICTION_POLICY
    ? { status: 'ok', policy }
    : { status: 'unsafe', policy };
}
