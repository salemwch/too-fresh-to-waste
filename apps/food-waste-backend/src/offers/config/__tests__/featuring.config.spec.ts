/**
 * The auto-featuring job runs in its CronSchedule slot unless the environment
 * overrides it (.claude/work/backend-cpu-bursts.md T2).
 */

import { CronSchedule } from '../../../common/constants/cron-schedule.constant';

const loadSchedule = (override: string | undefined): string => {
  const saved = process.env['AUTO_FEATURE_CRON_SCHEDULE'];
  if (override === undefined) {
    delete process.env['AUTO_FEATURE_CRON_SCHEDULE'];
  } else {
    process.env['AUTO_FEATURE_CRON_SCHEDULE'] = override;
  }
  try {
    let schedule = '';
    jest.isolateModules(() => {
      // The value is read once, when the module loads.
      schedule = (require('../featuring.config') as { AUTO_FEATURE_CRON_SCHEDULE: string })
        .AUTO_FEATURE_CRON_SCHEDULE;
    });
    return schedule;
  } finally {
    if (saved === undefined) {
      delete process.env['AUTO_FEATURE_CRON_SCHEDULE'];
    } else {
      process.env['AUTO_FEATURE_CRON_SCHEDULE'] = saved;
    }
  }
};

describe('AUTO_FEATURE_CRON_SCHEDULE', () => {
  it('defaults to its CronSchedule slot', () => {
    expect(loadSchedule(undefined)).toBe(CronSchedule.OFFER_AUTO_FEATURE);
  });

  it('still takes an override from the environment', () => {
    expect(loadSchedule('0 */2 * * * *')).toBe('0 */2 * * * *');
  });
});
