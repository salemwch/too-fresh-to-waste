/**
 * A pickup start and end (`HH:mm`, Tunisia time) as minutes from midnight.
 * An end of 00:00 is midnight at the end of the day (1440), so a window may
 * run until midnight; a start of 00:00 is the start of the day.
 */
export function pickupMinutes(startTime: string, endTime: string): { start: number; end: number } {
  const rawEnd = minutesOfDay(endTime);
  return { start: minutesOfDay(startTime), end: rawEnd === 0 ? 1440 : rawEnd };
}

/** A time of day (`HH:mm`) as minutes from midnight: 00:00 is 0. */
export function minutesOfDay(time: string): number {
  const [hour = '0', minute = '0'] = time.split(':');
  return parseInt(hour, 10) * 60 + parseInt(minute, 10);
}
