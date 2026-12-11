/**
 * CronSchedule: frequent jobs never start together (.claude/work/backend-cpu-bursts.md T2).
 *
 * On a 0.15 CPU quota, a dozen jobs starting in the same second froze the
 * process for 1.3-3 s, and requests arriving with them waited too. Firing
 * times are computed by `cron` 4, the parser @nestjs/schedule runs, over a
 * full day.
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

import { CronExpression } from '@nestjs/schedule';
import { CronTime } from 'cron';

import { CronSchedule } from '../cron-schedule.constant';

const DAY_START = new Date('2026-10-19T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_GAP_MS = 5_000;
/** Hourly or more often: these must come from CronSchedule. */
const FREQUENT_PER_DAY = 24;

/** Jobs declared with a time zone; every other one runs in the server's (UTC). */
const TIME_ZONES: Partial<Record<keyof typeof CronSchedule, string>> = {
  PAYMENT_EXPIRY: 'Africa/Tunis',
  PAYMENT_RECONCILIATION: 'Africa/Tunis',
};

const firesInOneDay = (expression: string, timeZone = 'UTC'): number[] => {
  const time = new CronTime(expression, timeZone);
  const fires: number[] = [];
  let cursor = new Date(DAY_START.getTime() - 1);
  for (;;) {
    const next = time.getNextDateFrom(cursor).toMillis();
    if (next >= DAY_START.getTime() + DAY_MS) {
      return fires;
    }
    fires.push(next);
    cursor = new Date(next);
  }
};

const EXPECTED_PER_DAY: Record<keyof typeof CronSchedule, number> = {
  VOTING_BALLOT_CLOSE: 1440,
  OFFER_AUTO_FEATURE: 288,
  PAYMENT_EXPIRY: 720,
  PAYMENT_RECONCILIATION: 288,
  DELIVERY_TIMEOUT_SWEEP: 288,
  PICKUP_REMINDER_SWEEP: 288,
  ESTABLISHMENT_REACTIVATION: 288,
  SUPPORT_EMAIL_SWEEP: 288,
  REVIEW_OWNER_NOTICE_SWEEP: 288,
  SEASON_WINNER_NOTICE_SWEEP: 288,
  SEASON_LIVE_WINNERS: 288,
  LOYALTY_ORDER_COMPLETION_SWEEP: 288,
  OFFER_EXPIRY: 288,
  VOTING_COMMUNITY_GOAL: 288,
  VOTING_SNAPSHOT_RETRY: 288,
  NOTIFICATION_ENGINE_SWEEP: 288,
  STORE_STOP_SWEEP: 144,
  OWNER_HOLD_SWEEP: 144,
  FAVORITE_BACK_COMEBACKS: 1440,
  DAILY_BAGS_SWEEP: 1440,
  DYNAMIC_PRICING_SWEEP: 288,
  DONATION_CHOICE_SWEEP: 288,
  ORDER_EXPIRY: 144,
  INVENTORY_HOURLY: 24,
  MODERATION_HOURLY: 24,
  PRIVATE_UPLOAD_SWEEP: 24,
  LOYALTY_OWED_ORDER_SWEEP: 24,
  SEASON_QUALIFY_REMINDER: 24,
  PRIZE_IMAGE_SWEEP: 1,
};

/** Each item with the one after it. */
const consecutive = <T>(items: readonly T[]): [T, T][] =>
  items.flatMap((item, i) => {
    const next = items[i + 1];
    return next === undefined ? [] : [[item, next] as [T, T]];
  });

const names = Object.keys(CronSchedule) as (keyof typeof CronSchedule)[];

describe('CronSchedule', () => {
  it.each(names)('%s keeps its rate', name => {
    expect(firesInOneDay(CronSchedule[name], TIME_ZONES[name])).toHaveLength(
      EXPECTED_PER_DAY[name],
    );
  });

  it('never starts two jobs within 5 seconds of each other', () => {
    const fires = names
      .flatMap(name =>
        firesInOneDay(CronSchedule[name], TIME_ZONES[name]).map(at => ({ at, name })),
      )
      .sort((a, b) => a.at - b.at);

    const tooClose = consecutive(fires)
      .filter(([previous, fire]) => fire.at - previous.at < MIN_GAP_MS)
      .map(
        ([previous, fire]) =>
          `${new Date(previous.at).toISOString()} ${previous.name} / ${fire.name}`,
      );

    expect(tooClose).toEqual([]);
  });

  it('fails the gap check when two jobs share a slot (the check can fail)', () => {
    const together = [
      ...firesInOneDay(CronSchedule.DELIVERY_TIMEOUT_SWEEP),
      ...firesInOneDay('15 */5 * * * *'),
    ].sort((a, b) => a - b);

    const gaps = consecutive(together).map(([previous, at]) => at - previous);
    expect(Math.min(...gaps)).toBeLessThan(MIN_GAP_MS);
  });
});

/**
 * Every `@Cron` in src that fires hourly or more often must take its slot from
 * CronSchedule, or a new job lands on second 0 again and nothing notices.
 */
describe('@Cron adoption', () => {
  const SRC = join(__dirname, '..', '..', '..');

  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap(entry => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        return entry === '__tests__' || entry === 'node_modules' ? [] : sourceFiles(path);
      }
      return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
    });

  /**
   * Constants that are CronSchedule values under another name; their own specs
   * pin them (featuring.config.spec.ts, payment-reconciliation.monitor.spec.ts).
   */
  const DERIVED = new Set(['RECONCILIATION_SCHEDULE', 'AUTO_FEATURE_CRON_SCHEDULE']);

  const decorators = sourceFiles(SRC).flatMap(file =>
    [...readFileSync(file, 'utf8').matchAll(/@Cron\(\s*([^,)]+)/g)].map(match => ({
      where: relative(SRC, file),
      argument: (match[1] ?? '').trim(),
    })),
  );

  it('finds the decorators it checks', () => {
    expect(decorators.length).toBeGreaterThanOrEqual(names.length);
  });

  it('gives every frequent job a CronSchedule slot', () => {
    const offenders = decorators.flatMap(({ where, argument }) => {
      if (argument.startsWith('CronSchedule.') || DERIVED.has(argument)) {
        return [];
      }
      let expression: string | undefined;
      const literal = /^'([^']+)'$/.exec(argument);
      if (literal) {
        expression = literal[1];
      } else if (argument.startsWith('CronExpression.')) {
        expression =
          CronExpression[argument.slice('CronExpression.'.length) as keyof typeof CronExpression];
      }
      if (expression === undefined) {
        return [`${where}: cannot resolve ${argument}; use CronSchedule`];
      }
      return firesInOneDay(expression).length >= FREQUENT_PER_DAY
        ? [`${where}: ${argument} runs hourly or more; give it a CronSchedule slot`]
        : [];
    });

    expect(offenders).toEqual([]);
  });
});
