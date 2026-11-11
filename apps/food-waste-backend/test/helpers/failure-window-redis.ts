/**
 * An in-memory stand-in for the Redis client behind the per-account failure
 * limits (MfaChallengeService, ReauthenticationService), with the semantics of
 * the commands and Lua scripts they send: RESERVE_FAILURE_SCRIPT,
 * GIVE_BACK_SCRIPT and the challenge's attempt count, plus `set` NX/EX, `del`
 * and the `multi` that issues a challenge. Unit specs read the store itself
 * (what is counted, what is marked used, what is left) instead of asserting
 * calls.
 *
 * The scripts' behaviour on a real Redis is proven by the real-Redis specs
 * (`mfa-challenge.integration.spec.ts`, `signed-in-devices.integration.spec.ts`);
 * this fake only lets the services' own decisions be unit-tested. TTLs are
 * recorded, never run down.
 */
import {
  GIVE_BACK_SCRIPT,
  RESERVE_FAILURE_SCRIPT,
} from '../../src/auth/utils/failure-window-scripts';
import type { RedisService } from '../../src/redis/redis.service';

type Command = 'getClient' | 'eval' | 'set' | 'del' | 'exec';

interface EvalOptions {
  keys: string[];
  arguments?: string[];
}

export interface FailureWindowRedis {
  readonly strings: Map<string, string>;
  readonly hashes: Map<string, Map<string, string>>;
  readonly ttls: Map<string, number>;
  /** The RedisService the service under test is built with. */
  readonly service: RedisService;
  /** The next calls of `command` reject (all of them when `times` is omitted). */
  failOn: (command: Command, times?: number) => void;
  /** A string value as a number (0 when absent): a failure count. */
  count: (key: string) => number;
}

export function createFailureWindowRedis(): FailureWindowRedis {
  const strings = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const ttls = new Map<string, number>();
  const failures = new Map<Command, number>();

  const maybeFail = (command: Command): void => {
    const left = failures.get(command);
    if (left === undefined || left === 0) {
      return;
    }
    failures.set(command, left - 1);
    throw new Error(`redis ${command} refused`);
  };

  const del = (key: string): number => {
    const existed = strings.delete(key) || hashes.delete(key);
    ttls.delete(key);
    return existed ? 1 : 0;
  };

  const runScript = (script: string, { keys, arguments: args = [] }: EvalOptions): unknown => {
    const [first = '', second] = keys;
    if (script === RESERVE_FAILURE_SCRIPT) {
      const current = Number(strings.get(first) ?? '0');
      if (current >= Number(args[0])) {
        return -1;
      }
      strings.set(first, String(current + 1));
      if (!ttls.has(first)) {
        ttls.set(first, Number(args[1]));
      }
      return current + 1;
    }
    if (script === GIVE_BACK_SCRIPT) {
      const next = Number(strings.get(first) ?? '0') - 1;
      if (next <= 0) {
        del(first);
      } else {
        strings.set(first, String(next));
      }
      if (second !== undefined) {
        del(second);
      }
      return next;
    }
    if (script.includes("redis.call('HINCRBY'")) {
      const hash = hashes.get(first);
      const userId = hash?.get('userId');
      if (hash === undefined || userId === undefined) {
        return null;
      }
      const attempts = Number(hash.get('attempts') ?? '0') + 1;
      hash.set('attempts', String(attempts));
      if (attempts > Number(args[0])) {
        del(first);
      }
      return [userId, attempts, hash.get('rememberMe') ?? '0'];
    }
    throw new Error('failure-window-redis: a script this fake does not know');
  };

  const client = {
    eval: async (script: string, options: EvalOptions): Promise<unknown> => {
      await Promise.resolve();
      maybeFail('eval');
      return runScript(script, options);
    },
    set: async (
      key: string,
      value: string,
      options: { EX?: number; NX?: boolean } = {},
    ): Promise<string | null> => {
      await Promise.resolve();
      maybeFail('set');
      if (options.NX === true && (strings.has(key) || hashes.has(key))) {
        return null;
      }
      strings.set(key, value);
      if (options.EX !== undefined) {
        ttls.set(key, options.EX);
      }
      return 'OK';
    },
    del: async (key: string): Promise<number> => {
      await Promise.resolve();
      maybeFail('del');
      return del(key);
    },
    multi: () => {
      const steps: Array<() => void> = [];
      const chain = {
        hSet: (key: string, fields: Record<string, string>) => {
          steps.push(() => hashes.set(key, new Map(Object.entries(fields))));
          return chain;
        },
        expire: (key: string, seconds: number) => {
          steps.push(() => ttls.set(key, seconds));
          return chain;
        },
        exec: async (): Promise<unknown[]> => {
          await Promise.resolve();
          maybeFail('exec');
          for (const step of steps) {
            step();
          }
          return steps.map(() => 'OK');
        },
      };
      return chain;
    },
  };

  const service = {
    getClient: async () => {
      await Promise.resolve();
      maybeFail('getClient');
      return client;
    },
  } as unknown as RedisService;

  return {
    strings,
    hashes,
    ttls,
    service,
    failOn: (command, times = Number.POSITIVE_INFINITY) => {
      failures.set(command, times);
    },
    count: key => Number(strings.get(key) ?? '0'),
  };
}
