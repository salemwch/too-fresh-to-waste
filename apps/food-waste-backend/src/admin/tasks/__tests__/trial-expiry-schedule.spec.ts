/**
 * When the trial sweeps fire. The daily scan runs at Tunis midnight (a trial
 * ends at a Tunis midnight), so both the expression and the time zone matter:
 * without the zone it would fire at UTC midnight, an hour off. Reads the
 * metadata `@Cron` sets; constants from
 * node_modules/@nestjs/schedule/dist/schedule.constants.js.
 */
import 'reflect-metadata';
import { SCHEDULE_CRON_OPTIONS, SCHEDULER_NAME } from '@nestjs/schedule/dist/schedule.constants';

import { CronSchedule } from '../../../common/constants/cron-schedule.constant';
import { TrialExpiryTask } from '../trial-expiry.task';

const options = (method: keyof TrialExpiryTask) =>
  Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, TrialExpiryTask.prototype[method]) as {
    cronTime: string;
    timeZone?: string;
  };

describe('TrialExpiryTask schedule', () => {
  it('scans daily at midnight Tunis time', () => {
    const o = options('handleTrialExpiryScan');

    expect(o.cronTime).toBe('0 0 * * *');
    expect(o.timeZone).toBe('Africa/Tunis');
    expect(
      Reflect.getMetadata(SCHEDULER_NAME, TrialExpiryTask.prototype.handleTrialExpiryScan),
    ).toBe('trial-expiry-scan');
  });

  it('sweeps stopped stores on the registered STORE_STOP_SWEEP slot', () => {
    expect(options('handleStoreStopSweep').cronTime).toBe(CronSchedule.STORE_STOP_SWEEP);
  });
});
