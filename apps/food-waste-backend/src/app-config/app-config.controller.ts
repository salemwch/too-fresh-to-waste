import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../common/decorators/public.decorator';

import { LEGACY_FORCE_VERSION_NAME, LEGACY_NO_MINIMUM, minAndroidVersionCode } from './app-build';
import { AppVersionResponseDto } from './dto/app-version.dto';
import { FeaturesResponseDto } from './dto/features.dto';
import { FeatureFlag, isFeatureEnabled, isKillSwitchOn, KillSwitch } from './feature-flags';
import { signupRefusal } from './signup-policy';

@ApiTags('Config')
@Controller('config')
export class AppConfigController {
  private readonly updateUrl: string;

  constructor(private readonly configService: ConfigService) {
    this.updateUrl = this.configService.get<string>(
      'APP_UPDATE_URL',
      'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app',
    );
  }

  @Get('app-version')
  @Public()
  @ApiOperation({
    summary: 'The minimum Android build the API serves',
    description:
      'The same minimum AppVersionGuard holds mobile requests to. A newer build itself is ' +
      'reported to the app by Google Play, not here.',
  })
  @ApiOkResponse({ type: AppVersionResponseDto })
  getAppVersion(): { status: string; message: string; data: AppVersionResponseDto } {
    const minVersionCode = minAndroidVersionCode(this.configService);
    const legacy = minVersionCode > 0 ? LEGACY_FORCE_VERSION_NAME : LEGACY_NO_MINIMUM;
    return {
      status: 'success',
      message: 'App version config retrieved',
      data: {
        minVersionCode,
        updateUrl: this.updateUrl,
        minVersion: legacy,
        latestVersion: legacy,
      },
    };
  }

  @Get('features')
  @Public()
  @ApiOperation({
    summary: 'Runtime feature flags',
    description:
      'Lets a shipped client hide a feature without a store release. The server enforces ' +
      'every switch itself. Clients treat an unreachable endpoint as "off" for anything that ' +
      'takes money, and use their last known value (else "on") for the kill switches.',
  })
  @ApiOkResponse({ type: FeaturesResponseDto })
  getFeatures(): { status: string; message: string; data: FeaturesResponseDto } {
    return {
      status: 'success',
      message: 'Feature flags retrieved',
      data: {
        onlinePayment: isFeatureEnabled(this.configService, FeatureFlag.ONLINE_PAYMENT),
        deliveryOrders: isKillSwitchOn(this.configService, KillSwitch.DELIVERY_ORDERS),
        googleSignIn: isKillSwitchOn(this.configService, KillSwitch.GOOGLE_SIGN_IN),
        googleSignup: signupRefusal(this.configService, 'google') === null,
        newSignups: signupRefusal(this.configService, 'email') === null,
      },
    };
  }
}
