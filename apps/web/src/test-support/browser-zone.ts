/**
 * Makes the browser report `zone` and read its local clock there, for a test.
 *
 * Jest pins the process to UTC (`global-setup-tz.js`), and a running process
 * cannot change zone, so this replaces what a page could read the browser's
 * zone from: `Intl.DateTimeFormat().resolvedOptions().timeZone` and `Date`'s
 * local getters (hours, minutes, day of month...), all answered as in `zone`.
 * Code that reads the Tunisia clock (`lib/tunis-clock`) asks for its own zone
 * explicitly and is not affected; code that reads the browser's clock is.
 *
 * Restore with `jest.restoreAllMocks()`.
 */
export function browserIn(zone: string): void {
  // A suite may already report another zone: start from the real method.
  const current = Intl.DateTimeFormat.prototype.resolvedOptions;
  if (jest.isMockFunction(current)) current.mockRestore();
  const realResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...realResolvedOptions.call(this), timeZone: zone };
  });

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
  });
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const local = (date: Date) => {
    const p = parts.formatToParts(new Date(date.getTime()));
    const n = (type: Intl.DateTimeFormatPartTypes) => Number(p.find(x => x.type === type)?.value);
    return {
      year: n('year'),
      month: n('month') - 1,
      day: n('day'),
      hours: n('hour') % 24,
      minutes: n('minute'),
      seconds: n('second'),
      weekday: WEEKDAYS.indexOf(p.find(x => x.type === 'weekday')?.value ?? ''),
    };
  };
  const proto = Date.prototype;
  jest.spyOn(proto, 'getFullYear').mockImplementation(function (this: Date) {
    return local(this).year;
  });
  jest.spyOn(proto, 'getMonth').mockImplementation(function (this: Date) {
    return local(this).month;
  });
  jest.spyOn(proto, 'getDate').mockImplementation(function (this: Date) {
    return local(this).day;
  });
  jest.spyOn(proto, 'getDay').mockImplementation(function (this: Date) {
    return local(this).weekday;
  });
  jest.spyOn(proto, 'getHours').mockImplementation(function (this: Date) {
    return local(this).hours;
  });
  jest.spyOn(proto, 'getMinutes').mockImplementation(function (this: Date) {
    return local(this).minutes;
  });
  jest.spyOn(proto, 'getSeconds').mockImplementation(function (this: Date) {
    return local(this).seconds;
  });
  jest.spyOn(proto, 'getTimezoneOffset').mockImplementation(function (this: Date) {
    const l = local(this);
    const asUtc = Date.UTC(l.year, l.month, l.day, l.hours, l.minutes, l.seconds);
    return Math.round((Math.floor(this.getTime() / 1000) * 1000 - asUtc) / 60_000);
  });
}
