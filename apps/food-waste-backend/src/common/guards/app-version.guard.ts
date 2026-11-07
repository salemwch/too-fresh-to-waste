import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Logger,
  HttpException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';

import { minAndroidVersionCode, parseVersionCode } from '../../app-config/app-build';
import { appError } from '../errors';

/**
 * Holds a mobile request to the minimum Android build (`app-config/app-build.ts`).
 *
 * - Not mobile (`X-Platform` other than `mobile`): passes.
 * - Neither `X-App-Build` nor `X-App-Version`: 400 `APP_UPDATE_REQUIRED`. No
 *   build of the app ever sent a request like that.
 * - `X-App-OS: ios`: not held to the Android minimum. No iOS build has shipped;
 *   one gets its own minimum when it does.
 * - Otherwise the build is `X-App-Build`, and a request without a readable one
 *   is a build from before 2026-11-07 (they send only `X-App-Version`), read as
 *   0 - below any minimum that is set, served while none is.
 * - Below the minimum: 426 `APP_UPDATE_REQUIRED` with `minVersionCode`.
 */
@Injectable()
export class AppVersionGuard implements CanActivate {
  private readonly logger = new Logger(AppVersionGuard.name);

  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();

    if (req.headers['x-platform'] !== 'mobile') {
      return true;
    }

    const buildHeader = req.headers['x-app-build'];
    if (buildHeader === undefined && req.headers['x-app-version'] === undefined) {
      this.logger.warn(`Mobile request without X-App-Build or X-App-Version from ${req.ip}`);
      throw new BadRequestException(appError('APP_UPDATE_REQUIRED'));
    }

    if (req.headers['x-app-os'] === 'ios') {
      return true;
    }

    const minVersionCode = minAndroidVersionCode(this.configService);
    const versionCode = parseVersionCode(buildHeader) ?? 0;

    if (versionCode < minVersionCode) {
      this.logger.warn(
        `Outdated Android build ${versionCode} (min: ${minVersionCode}) from ${req.ip}`,
      );
      throw new HttpException(appError('APP_UPDATE_REQUIRED', undefined, { minVersionCode }), 426);
    }

    return true;
  }
}
