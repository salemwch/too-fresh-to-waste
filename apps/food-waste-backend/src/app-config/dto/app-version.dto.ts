import { ApiProperty } from '@nestjs/swagger';

export class AppVersionResponseDto {
  @ApiProperty({
    type: Number,
    example: 42,
    description:
      'The lowest Android versionCode still served (MIN_ANDROID_VERSION_CODE); 0 = no minimum. ' +
      'Below it, the routes that carry AppVersionGuard (sign-in, refresh, placing an order, the ' +
      'handover steps) answer 426 APP_UPDATE_REQUIRED.',
  })
  minVersionCode!: number;

  @ApiProperty({
    type: String,
    example: 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app',
    description: 'Where to update when Play in-app updates are not available',
  })
  updateUrl!: string;

  @ApiProperty({
    type: String,
    example: '0.0.0',
    description:
      'Read only by builds from before 2026-11-07, which compare their version name: ' +
      '"1.0.1" while a minimum is set (every such build calls itself 1.0.0), else "0.0.0".',
  })
  minVersion!: string;

  @ApiProperty({
    type: String,
    example: '0.0.0',
    description: 'Read only by builds from before 2026-11-07; the same value as minVersion.',
  })
  latestVersion!: string;
}
