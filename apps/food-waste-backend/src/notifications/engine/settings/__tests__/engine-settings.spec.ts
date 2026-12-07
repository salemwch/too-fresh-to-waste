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

describe('quietHoursProblem: the exact verdict', () => {
  const invalid = {
    code: 'NOTIFICATION_QUIET_HOURS_INVALID',
    params: { startMin: '20:00', startMax: '23:59', endMin: '06:00', endMax: '10:00' },
  };

  it.each([
    ['a start that is not HH:mm but sorts inside the range', '22:0', '08:00'],
    ['an end that is not HH:mm but sorts inside the range', '22:00', '08:0'],
    ['a start with seconds', '22:00:00', '08:00'],
    ['an end with seconds', '22:00', '08:00:00'],
    ['a start with a digit in front', '222:00', '08:00'],
    ['an end with a digit in front', '22:00', '108:00'],
    ['a start with a digit after', '22:000', '08:00'],
    ['an end with a digit after', '22:00', '08:000'],
    ['both malformed', '22:0', '08:0'],
    ['a start below its range', '19:59', '08:00'],
    ['an end above its range', '22:00', '10:01'],
    ['an end below its range', '22:00', '05:59'],
  ])('refuses %s, naming the bounds', (_label, start, end) => {
    expect(quietHoursProblem({ start, end })).toStrictEqual(invalid);
  });

  it('refuses a window under 8 hours, naming the minimum in hours', () => {
    expect(quietHoursProblem({ start: '23:00', end: '06:00' })).toStrictEqual({
      code: 'NOTIFICATION_QUIET_HOURS_TOO_SHORT',
      params: { hours: 8 },
    });
  });

  it('accepts exactly 8 hours, and the widest window', () => {
    expect(quietHoursProblem({ start: '22:00', end: '06:00' })).toBeNull();
    expect(quietHoursProblem({ start: '20:00', end: '10:00' })).toBeNull();
    expect(quietHoursProblem({ start: '23:59', end: '08:00' })).toBeNull();
  });
});

describe('clampSettings: what it says it changed', () => {
  const stored = (over: Record<string, unknown>) => ({ ...DEFAULT_ENGINE_SETTINGS, ...over });

  it('names a number that is not a whole number, once', () => {
    expect(clampSettings(stored({ maxWaves: 'three' })).clamped).toEqual(['maxWaves']);
    expect(clampSettings(stored({ maxWaves: 2.5 })).clamped).toEqual(['maxWaves']);
  });

  it.each([
    ['a start that is invalid', { start: '19:00', end: '08:00' }],
    ['an end that is invalid', { start: '22:00', end: '11:00' }],
    ['a window that is too short', { start: '23:59', end: '06:00' }],
    ['a start that is not text', { start: 2200, end: '08:00' }],
    ['no hours at all', {}],
    ['hours that are not an object', 'night'],
  ])('names quietHours and uses the default window for %s', (_label, quietHours) => {
    const { settings, clamped } = clampSettings(stored({ quietHours }));
    expect(clamped).toEqual(['quietHours']);
    expect(settings.quietHours).toEqual(DEFAULT_ENGINE_SETTINGS.quietHours);
  });

  it('names quietHours when only the start, or only the end, is replaced', () => {
    expect(clampSettings(stored({ quietHours: { start: '19:00', end: '08:00' } })).clamped).toEqual(
      ['quietHours'],
    );
    expect(clampSettings(stored({ quietHours: { start: '22:00', end: '11:00' } })).clamped).toEqual(
      ['quietHours'],
    );
  });

  it('keeps a valid custom window and names nothing', () => {
    const quietHours = { start: '21:00', end: '07:00' };
    expect(clampSettings(stored({ quietHours }))).toEqual({
      settings: { ...DEFAULT_ENGINE_SETTINGS, quietHours },
      clamped: [],
    });
  });

  it.each([
    ['no types', { types: undefined }],
    ['types that are not an object', { types: 'all' }],
    ['no favourite-back entry', { types: {} }],
    ['an entry that is not an object', { types: { favorite_back: true } }],
    ['an enabled flag that is not a boolean', { types: { favorite_back: { enabled: 'yes' } } }],
  ])('names types and enables the message for %s', (_label, over) => {
    const { settings, clamped } = clampSettings(stored(over));
    expect(clamped).toEqual(['types']);
    expect(settings.types).toEqual({
      favorite_back: { enabled: true },
      price_reduced: { enabled: true },
    });
  });

  it.each([
    ['an entry that is not an object', { price_reduced: true }],
    ['an enabled flag that is not a boolean', { price_reduced: { enabled: 'no' } }],
  ])('names types and enables price_reduced for %s', (_label, entry) => {
    const { settings, clamped } = clampSettings(
      stored({ types: { favorite_back: { enabled: false }, ...entry } }),
    );
    expect(clamped).toEqual(['types']);
    expect(settings.types).toEqual({
      favorite_back: { enabled: false },
      price_reduced: { enabled: true },
    });
  });

  it('reads a version saved before price_reduced existed as on, and names nothing', () => {
    const { settings, clamped } = clampSettings(
      stored({ types: { favorite_back: { enabled: false } } }),
    );
    expect(clamped).toEqual([]);
    expect(settings.types).toEqual({
      favorite_back: { enabled: false },
      price_reduced: { enabled: true },
    });
  });

  it.each([
    [{ favorite_back: { enabled: false }, price_reduced: { enabled: true } }],
    [{ favorite_back: { enabled: true }, price_reduced: { enabled: false } }],
  ])('keeps an admin switch-off, and names nothing (%j)', types => {
    expect(clampSettings(stored({ types }))).toEqual({
      settings: { ...DEFAULT_ENGINE_SETTINGS, types },
      clamped: [],
    });
  });
});
