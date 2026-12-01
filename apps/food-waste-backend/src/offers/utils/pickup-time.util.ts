/**
 * A pickup start and end (`HH:mm`, Tunisia time) as minutes from midnight.
 * An end of 00:00 is midnight at the end of the day (1440), so a window may
 * run until midnight; a start of 00:00 is the start of the day.
 */
export function pickupMinutes(startTime: string, endTime: string): { start: number; end: number } {
  const [startHour = '0', startMinute = '0'] = startTime.split(':');
  const [endHour = '0', endMinute = '0'] = endTime.split(':');
  const rawEnd = parseInt(endHour, 10) * 60 + parseInt(endMinute, 10);
  return {
    start: parseInt(startHour, 10) * 60 + parseInt(startMinute, 10),
    end: rawEnd === 0 ? 1440 : rawEnd,
  };
}
