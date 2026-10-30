import type { EngineSettings } from '../../../settings/engine-settings';
import type { EngineSettingsService } from '../../../settings/engine-settings.service';

/** The engine settings of one tick, read when first asked for; a failed read rejects every ask. */
export type TickSettings = () => Promise<EngineSettings>;

/**
 * One settings read shared by a tick's steps (plan 1C, Global Constraints:
 * "read once per tick"). Lazy, so a tick that never needs them (the flag
 * off) does not read them. A failure is the same rejection for every step:
 * nothing is planned that tick (fail closed).
 */
export function tickSettings(service: Pick<EngineSettingsService, 'current'>): TickSettings {
  let read: Promise<EngineSettings> | undefined;
  return async () => {
    read ??= service.current().then(view => view.settings);
    const settings = await read;
    return settings;
  };
}
