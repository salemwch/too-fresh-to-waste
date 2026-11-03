import { ENGINE_QUIET_HOURS_BOUNDS, engineQuietHoursIssue } from '../notification-engine.constants';

/**
 * The quiet-hours check both sides run: the backend refuses a window it calls
 * an issue, and the web admin stops the save before sending. A window this
 * lets through is one promotional pushes go out around.
 */
describe('engineQuietHoursIssue', () => {
  it('accepts the widest window the bounds allow, both ends included', () => {
    expect(engineQuietHoursIssue({ start: '20:00', end: '10:00' })).toBeNull();
  });

  it('accepts each bound exactly, as long as the window lasts long enough', () => {
    const { startMin, startMax, endMin, endMax } = ENGINE_QUIET_HOURS_BOUNDS;
    expect(engineQuietHoursIssue({ start: startMin, end: endMin })).toBeNull();
    expect(engineQuietHoursIssue({ start: startMax, end: endMax })).toBeNull();
  });

  it.each([
    ['a start one minute before the earliest', { start: '19:59', end: '07:00' }],
    ['an end one minute before the earliest', { start: '22:00', end: '05:59' }],
    ['an end one minute after the latest', { start: '22:00', end: '10:01' }],
    ['a start in the morning', { start: '08:00', end: '09:00' }],
  ])('is "range" for %s', (_, quiet) => {
    expect(engineQuietHoursIssue(quiet)).toBe('range');
  });

  it.each([
    ['one digit for the hour', { start: '9:00', end: '07:00' }],
    ['hour 24', { start: '24:00', end: '07:00' }],
    // Both sort inside their bounds as text, so only the format check sees them.
    ['minute 60 in the start', { start: '22:60', end: '07:00' }],
    ['minute 60 in the end', { start: '22:00', end: '07:60' }],
    ['an empty end', { start: '22:00', end: '' }],
    ['seconds', { start: '22:00:00', end: '07:00' }],
    ['no colon', { start: '2200', end: '07:00' }],
  ])('is "range" for a malformed time: %s', (_, quiet) => {
    expect(engineQuietHoursIssue(quiet)).toBe('range');
  });

  it('is "too_short" one minute under the minimum, and fine at the minimum', () => {
    // 23:01 to 07:00 is 7 h 59; 23:00 to 07:00 is exactly 8 h.
    expect(ENGINE_QUIET_HOURS_BOUNDS.minMinutes).toBe(8 * 60);
    expect(engineQuietHoursIssue({ start: '23:01', end: '07:00' })).toBe('too_short');
    expect(engineQuietHoursIssue({ start: '23:00', end: '07:00' })).toBeNull();
  });

  it('measures across midnight: the latest start and the earliest end are too short', () => {
    expect(engineQuietHoursIssue({ start: '23:59', end: '06:00' })).toBe('too_short');
  });
});
