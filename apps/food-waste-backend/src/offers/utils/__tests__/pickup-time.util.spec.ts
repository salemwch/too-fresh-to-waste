import { minutesOfDay, pickupMinutes } from '../pickup-time.util';

describe('pickupMinutes', () => {
  it.each([
    ['10:00', '12:00', { start: 600, end: 720 }],
    ['00:00', '01:30', { start: 0, end: 90 }],
    ['22:00', '00:00', { start: 1320, end: 1440 }],
    ['23:00', '23:59', { start: 1380, end: 1439 }],
  ])('%s to %s', (start, end, minutes) => {
    expect(pickupMinutes(start, end)).toEqual(minutes);
  });

  it('a 00:00 start is the start of the day, so 00:00 to 00:00 is the whole day', () => {
    expect(pickupMinutes('00:00', '00:00')).toEqual({ start: 0, end: 1440 });
  });
});

describe('minutesOfDay', () => {
  it.each([
    ['00:00', 0],
    ['00:01', 1],
    ['18:30', 1110],
    ['23:59', 1439],
  ])('%s is %d', (time, minutes) => {
    expect(minutesOfDay(time)).toBe(minutes);
  });
});
