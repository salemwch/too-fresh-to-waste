/**
 * The store page spec builds its own testing module, so it would stay green
 * with the route missing from the app. This holds the app's own wiring.
 */
import { MODULE_METADATA } from '@nestjs/common/constants';

import { PublicMerchantController } from '../public-merchant.controller';
import { PublicMerchantService } from '../public-merchant.service';
import { PublicModule } from '../public.module';

describe('PublicModule', () => {
  it('serves the store page route', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, PublicModule)).toContain(
      PublicMerchantController,
    );
  });

  it('provides the store page service', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PublicModule)).toContain(
      PublicMerchantService,
    );
  });
});
