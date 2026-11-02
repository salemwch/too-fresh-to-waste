import type { ApiSchemas } from '@foodwaste/shared';

/** The notification engine's admin API (`/admin/notifications/engine/*`), from the generated types. */
export type EngineSettings = ApiSchemas['EngineSettingsDto'];
export type EngineSettingsVersion = ApiSchemas['EngineSettingsResponseDto'];
export type EngineHistory = ApiSchemas['EngineHistoryResponseDto'];
export type UpdateEngineSettings = ApiSchemas['UpdateEngineSettingsDto'];
export type RollbackEngineSettings = ApiSchemas['RollbackEngineSettingsDto'];
export type EngineCopy = ApiSchemas['EngineCopyResponseDto'];
export type UpdateEngineCopy = ApiSchemas['UpdateEngineCopyDto'];
export type CopyPreview = ApiSchemas['CopyPreviewResponseDto'];
export type OfferCopyPreview = ApiSchemas['OfferCopyPreviewResponseDto'];
export type CopyPreviewForm = ApiSchemas['PreviewFormDto'];
export type CopyViolation = ApiSchemas['CopyViolationDto'];
export type EngineStats = ApiSchemas['EngineStatsResponseDto'];
export type EngineStatTotal = ApiSchemas['EngineStatTotalDto'];
export type EngineStatRow = ApiSchemas['EngineStatRowDto'];

/** Either preview, in one shape: `sendableNow` is null for the worst-case examples, which are no real offer. */
export type CopyPreviewResult = CopyPreview & {
  sendableNow: boolean | null;
  reason: string | null;
};
