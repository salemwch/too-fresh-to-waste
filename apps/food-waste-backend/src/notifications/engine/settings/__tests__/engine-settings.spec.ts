import {
  clampSettings,
  DEFAULT_ENGINE_SETTINGS,
  NUMERIC_SETTING_BOUNDS,
  NUMERIC_SETTINGS,
  quietHoursProblem,
} from '../engine-settings';

describe('engine settings', () => {
  describe('clampSettings', () => {
    it('reads stored defaults as they are', () => {
      expect(clampSettings(DEFAULT_ENGINE_SETTINGS)).toEqual({
        settings: DEFAULT_ENGINE_SETTINGS,
        clamped: [],
      });
    });

    it.each([undefined, null, 'x', 42, []])('reads %p as the defaults, all clamped', raw => {
      const { settings, clamped } = clampSettings(raw);
      expect(settings).toEqual(DEFAULT_ENGINE_SETTINGS);
      expect(clamped.length).toBeGreaterThan(0);
    });

    it.each(NUMERIC_SETTINGS)('%s: below, above, fractional and text are never applied', key => {
      const { min, max, fallback } = NUMERIC_SETTING_BOUNDS[key];
      const read = (value: unknown) => clampSettings({ ...DEFAULT_ENGINE_SETTINGS, [key]: value });

      expect(read(min - 1)).toEqual({
        settings: { ...DEFAULT_ENGINE_SETTINGS, [key]: min },
        clamped: [key],
      });
      expect(read(max + 1)).toEqual({
        settings: { ...DEFAULT_ENGINE_SETTINGS, [key]: max },
        clamped: [key],
      });
      expect(read(min + 0.5).settings[key]).toBe(fallback);
      expect(read(String(max)).settings[key]).toBe(fallback);
      expect(read(Number.NaN).settings[key]).toBe(fallback);
      expect(read(min)).toEqual({
        settings: { ...DEFAULT_ENGINE_SETTINGS, [key]: min },
        clamped: [],
      });
      expect(read(max)).toEqual({
        settings: { ...DEFAULT_ENGINE_SETTINGS, [key]: max },
        clamped: [],
      });
    });

    it('a quiet-hours window outside the bounds is the default window, never "no quiet hours"', () => {
      const { settings, clamped } = clampSettings({
        ...DEFAULT_ENGINE_SETTINGS,
        quietHours: { start: '23:30', end: '06:00' },
      });
      expect(settings.quietHours).toEqual(DEFAULT_ENGINE_SETTINGS.quietHours);
      expect(clamped).toEqual(['quietHours']);
    });

    it('a type switch that is not a boolean is on', () => {
      const { settings } = clampSettings({
        ...DEFAULT_ENGINE_SETTINGS,
        types: { favorite_back: { enabled: 'no' } },
      });
      expect(settings.types.favorite_back.enabled).toBe(true);
    });

    it('drops a key it does not know, so a stored field can never reach an invariant', () => {
      const { settings, clamped } = clampSettings({
        ...DEFAULT_ENGINE_SETTINGS,
        consentRequired: false,
      });
      expect(settings).toEqual(DEFAULT_ENGINE_SETTINGS);
      expect(clamped).toEqual(['consentRequired']);
    });
  });

  describe('quietHoursProblem', () => {
    it.each([
      ['22:00', '08:00', null],
      ['20:00', '10:00', null],
      ['22:00', '06:00', null],
      ['23:59', '08:00', null],
      ['23:00', '06:00', 'NOTIFICATION_QUIET_HOURS_TOO_SHORT'],
      ['23:59', '07:58', 'NOTIFICATION_QUIET_HOURS_TOO_SHORT'],
      ['19:59', '08:00', 'NOTIFICATION_QUIET_HOURS_INVALID'],
      ['22:00', '10:01', 'NOTIFICATION_QUIET_HOURS_INVALID'],
      ['22:00', '05:59', 'NOTIFICATION_QUIET_HOURS_INVALID'],
      ['24:00', '08:00', 'NOTIFICATION_QUIET_HOURS_INVALID'],
      ['7:00', '08:00', 'NOTIFICATION_QUIET_HOURS_INVALID'],
    ])('%s - %s: %s', (start, end, code) => {
      expect(quietHoursProblem({ start, end })?.code ?? null).toBe(code);
    });
  });
});
