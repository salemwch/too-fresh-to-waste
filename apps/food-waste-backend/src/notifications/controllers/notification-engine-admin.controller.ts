import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ENGINE_STATS_MAX_RANGE_DAYS } from '@foodwaste/shared';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { FeatureFlag, isFeatureEnabled } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { GetUser } from '../../common/decorators/get-user.decorator';
import { appError, localizeError, resolveErrorLocale } from '../../common/errors/app-error';
import { fieldErrorsException } from '../../common/errors/validation-errors';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';
import { EngineStatsQueryDto, EngineStatsResponseDto } from '../dto/engine-stats.dto';
import { BODY_MAX, LEAD_MAX, TITLE_MAX } from '../engine/copy/copy-guard';
import { FAVORITE_BACK_DEFAULT_COPY } from '../engine/messages/favorite-back/favorite-back.copy';
import {
  favoriteBackFactsOf,
  readFavoriteBackFacts,
} from '../engine/messages/favorite-back/favorite-back.facts';
import { FavoriteBackFactsLoader } from '../engine/messages/favorite-back/favorite-back-facts.loader';
import { checkFavoriteBackOffer } from '../engine/messages/favorite-back/favorite-back.offer-check';
import {
  previewOffer,
  previewWorstCases,
} from '../engine/messages/favorite-back/favorite-back.preview';
import {
  COPY_SLOTS,
  type CopyOverride,
  parseCopyOverride,
  SLOT_RULES,
} from '../engine/messages/favorite-back/favorite-back.slots';
import { validateFavoriteBackCopy } from '../engine/messages/favorite-back/favorite-back.validation';
import {
  CopyPreviewResponseDto,
  EngineCopyResponseDto,
  EngineHistoryQueryDto,
  EngineHistoryResponseDto,
  EngineSettingsResponseDto,
  OfferCopyPreviewResponseDto,
  PreviewCopyDto,
  RollbackEngineSettingsDto,
  UpdateEngineCopyDto,
  UpdateEngineSettingsDto,
} from '../engine/settings/engine-settings.dto';
import {
  EngineSettingsService,
  type EngineSettingsView,
} from '../engine/settings/engine-settings.service';
import { dayLabelOf, NotificationStatsService } from '../outcomes/notification-stats.service';

const settingsOf = (view: EngineSettingsView): EngineSettingsResponseDto => {
  const { copy: _ignoredCopy, ...rest } = view;
  return rest;
};
const copyOf = (view: EngineSettingsView): EngineCopyResponseDto => ({
  version: view.version,
  defaults: { ...FAVORITE_BACK_DEFAULT_COPY },
  override: { ...(view.copy.favorite_back ?? {}) },
  slots: COPY_SLOTS.map(slot => ({
    slot,
    allowed: [...SLOT_RULES[slot].allowed],
    required: [...SLOT_RULES[slot].required],
    urgency: SLOT_RULES[slot].urgency,
  })),
  limits: { title: TITLE_MAX, body: BODY_MAX, lead: LEAD_MAX },
});

/**
 * The engine's settings and the favourite-back wording, admin only. Every
 * write names the version it was made on (`baseVersion`): another save since
 * is a 409, and the page reloads.
 */
@ApiTags('Admin - Notifications')
@Controller('admin/notifications/engine')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class NotificationEngineAdminController {
  constructor(
    private readonly engineSettings: EngineSettingsService,
    private readonly facts: FavoriteBackFactsLoader,
    private readonly config: ConfigService,
    private readonly outcomeStats: NotificationStatsService,
  ) {}

  @Get('settings')
  @ApiOperation({ summary: 'The engine settings in force' })
  @ApiOkResponse({ type: EngineSettingsResponseDto })
  async settings(): Promise<EngineSettingsResponseDto> {
    const view = await this.engineSettings.current();
    return settingsOf(view);
  }

  @Put('settings')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save the engine settings as a new version' })
  @ApiOkResponse({ type: EngineSettingsResponseDto })
  async saveSettings(
    @Body() dto: UpdateEngineSettingsDto,
    @GetUser('userId') adminId: string,
  ): Promise<EngineSettingsResponseDto> {
    const view = await this.engineSettings.saveSettings(dto, adminId);
    return settingsOf(view);
  }

  @Get('history')
  @ApiOperation({ summary: 'Saved versions, newest first' })
  @ApiOkResponse({ type: EngineHistoryResponseDto })
  async history(@Query() query: EngineHistoryQueryDto): Promise<EngineHistoryResponseDto> {
    const views = await this.engineSettings.history(query.limit ?? 20);
    return { versions: views.map(settingsOf) };
  }

  @Post('rollback/:version')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save an older version (0 = the code defaults) as the newest' })
  @ApiOkResponse({ type: EngineSettingsResponseDto })
  async rollback(
    @Param('version', ParseIntPipe) version: number,
    @Body() dto: RollbackEngineSettingsDto,
    @GetUser('userId') adminId: string,
  ): Promise<EngineSettingsResponseDto> {
    const view = await this.engineSettings.rollback(version, dto, adminId);
    return settingsOf(view);
  }

  @Get('stats')
  @ApiOperation({
    summary: 'Daily push outcomes and their rates over sent, Tunis days, at most 92 at once',
  })
  @ApiOkResponse({ type: EngineStatsResponseDto })
  async stats(@Query() query: EngineStatsQueryDto): Promise<EngineStatsResponseDto> {
    const from = dayLabelOf(query.from);
    const to = dayLabelOf(query.to);
    const days =
      from === null || to === null ? NaN : (to.getTime() - from.getTime()) / 86_400_000 + 1;
    if (!(days >= 1 && days <= ENGINE_STATS_MAX_RANGE_DAYS)) {
      throw new BadRequestException(
        appError('NOTIFICATION_STATS_RANGE_INVALID', { maxDays: ENGINE_STATS_MAX_RANGE_DAYS }),
      );
    }
    const read = await this.outcomeStats.read(query.from, query.to);
    return read;
  }

  @Get('copy/favorite-back')
  @ApiOperation({
    summary: 'The favourite-back wording: code defaults, the admin override, the slot rules',
  })
  @ApiOkResponse({ type: EngineCopyResponseDto })
  async copy(): Promise<EngineCopyResponseDto> {
    const view = await this.engineSettings.current();
    return copyOf(view);
  }

  @Put('copy/favorite-back')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save the favourite-back wording override as a new version' })
  @ApiOkResponse({ type: EngineCopyResponseDto })
  async saveCopy(
    @Body() dto: UpdateEngineCopyDto,
    @GetUser('userId') adminId: string,
  ): Promise<EngineCopyResponseDto> {
    const view = await this.engineSettings.saveCopy(dto, adminId);
    return copyOf(view);
  }

  @Post('copy/favorite-back/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Render the 72 worst cases of the stored wording, or of a draft' })
  @ApiOkResponse({ type: CopyPreviewResponseDto })
  async previewFixtures(
    @Body() dto: PreviewCopyDto,
    @Headers('accept-language') language: string | undefined,
  ): Promise<CopyPreviewResponseDto> {
    const override = await this.overrideFor(dto);
    return { forms: previewWorstCases(override), violations: this.violations(override, language) };
  }

  @Post('copy/favorite-back/preview/:offerId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Render one real offer in every language' })
  @ApiOkResponse({ type: OfferCopyPreviewResponseDto })
  async previewOffer(
    @ObjectIdParam('offerId') offerId: string,
    @Body() dto: PreviewCopyDto,
    @Headers('accept-language') language: string | undefined,
  ): Promise<OfferCopyPreviewResponseDto> {
    const override = await this.overrideFor(dto);
    const now = new Date();
    const source = await this.facts.source(offerId);
    const read = readFavoriteBackFacts(source);
    if (!read.ok && read.reason === 'offer_gone') {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    const { settings } = await this.engineSettings.current();
    // The engine's own offer check, so "sendable now" is what a send would meet before the person's checks.
    const sendable = await checkFavoriteBackOffer({
      featureOn: isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK),
      settings,
      now,
      facts: () => favoriteBackFactsOf(source, now),
    });
    return {
      forms: read.ok ? previewOffer(read.facts, override, now, settings.scarcityMaxLeft) : [],
      violations: this.violations(override, language),
      sendableNow: sendable.ok,
      reason: sendable.ok ? null : sendable.reason,
    };
  }

  /** A draft when one is sent (shape-checked: 400 on an unknown slot), else the stored override. */
  private async overrideFor(dto: PreviewCopyDto): Promise<CopyOverride> {
    if (dto.copy === undefined) {
      return (await this.engineSettings.current()).copy.favorite_back ?? {};
    }
    const { override, errors } = parseCopyOverride(dto.copy);
    if (errors.length > 0) {
      throw fieldErrorsException(errors);
    }
    return override;
  }

  private violations(override: CopyOverride, language: string | undefined) {
    const locale = resolveErrorLocale(language);
    return validateFavoriteBackCopy(override).map(violation => ({
      ...violation,
      params: { ...violation.params },
      message: localizeError(violation.code, locale, violation.params),
    }));
  }
}
