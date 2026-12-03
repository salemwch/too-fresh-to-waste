/**
 * The last link of the Surprise Bag registration chain: AppModule imports
 * AvailabilityModule. Left out, everything still compiles and every
 * availability spec passes (each builds its own module), while the running
 * API has no bag routes, no sweep and no alerts. Nothing else depends on the
 * module, so the AppModule wiring spec (test/boot) would compile without it.
 *
 * No database: AppModule is imported, never compiled, so nothing connects.
 * Importing it runs ConfigModule.forRoot, hence `isolateAppModuleEnv` first:
 * no `.env` is read and every credential is a placeholder.
 */
import { MODULE_METADATA } from '@nestjs/common/constants';

import { isolateAppModuleEnv } from '../../../test/helpers/app-module-env';
import { AvailabilityModule } from '../availability.module';

describe('AppModule and the Surprise Bags', () => {
  let restoreEnv: (() => void) | undefined;
  let imports: unknown[] = [];

  beforeAll(async () => {
    restoreEnv = isolateAppModuleEnv();
    const { AppModule } = await import('../../app.module');
    imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[] | undefined) ?? [];
  }, 60_000);

  afterAll(() => {
    restoreEnv?.();
  });

  it('AppModule imports AvailabilityModule, so the bag routes and the sweep run', () => {
    expect(imports).toContain(AvailabilityModule);
  });
});
