import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type {
  DriverCashQuery,
  DriverCashReconciliation,
  DriverReport,
  DriverReportDetail,
  DriverReportListItem,
  DriverReportQuery,
  CommissionLedgerRow,
  CommissionMerchantRow,
  CommissionQuery,
  CommissionSummary,
  AdminReviewRow,
  ModerateReviewPayload,
  PlatformAnalytics,
  AuditLogResponse,
  AuditLogExport,
  AuditLogExportParams,
  PublishingStopLift,
  RecentActivityResponse,
  AdminUser,
  AdminUserListResponse,
  UpdateUserStatusPayload,
  BulkUserActionPayload,
  UserSearchParams,
  UserOverview,
  UserActivityData,
  AdminEstablishment,
  AdminEstablishmentDetail,
  AuditLogItem,
  AdminEstablishmentListResponse,
  AdminEstablishmentOverview,
  ApproveEstablishmentPayload,
  UpdateEstablishmentStatusPayload,
  ExtendTrialPayload,
  MarkAsPaidPayload,
  EstablishmentSearchParams,
  EstablishmentStats,
  ModerationReport,
  ModerationDashboardStats,
  UpdateReportPayload,
  CreateModerationActionPayload,
  ReportSearchParams,
  SystemConfig,
  UpdateSystemConfigPayload,
  AuditLogSearchParams,
  AuditStats,
  AnalyticsPeriod,
  HealthCheckResult,
  LivenessResult,
  RealTimeMetrics,
  AdminOfferStats,
  AdminOfferItem,
  AdminOfferQuery,
  AdminLowPickupItem,
  AdminPriceViolationItem,
  AdminDeletedOfferItem,
  BulkOfferActionPayload,
  BulkOfferActionResult,
  AdminOrderItem,
  AdminOrderDetail,
  AdminOrderStats,
  AdminOrderQuery,
  AdminCancelOrderPayload,
  AdminRefundOrderPayload,
  AdminPaymentStats,
  AdminPayoutSummary,
  AdminNotificationStats,
  AdminBroadcastPayload,
  AdminBroadcastResult,
  AdminLeaderboardStats,
  AdminLeaderboardEntry,
  AdminTopMerchant,
  TeamMemberRow,
  TeamSearchParams,
  InviteTeamMemberPayload,
  UpdateTeamMemberRolePayload,
  UpdateTeamMemberPermissionsPayload,
  AdminPermission,
  SupportTicketRow,
  TicketStats,
  TicketSearchParams,
  UpdateTicketStatusPayload,
  AssignTicketPayload,
  UpdateTicketPriorityPayload,
  ReplyToTicketPayload,
  AnnouncementRow,
  AnnouncementSearchParams,
  CreateAnnouncementPayload,
  UpdateAnnouncementPayload,
  GeozoneRow,
  GeozoneStats,
  GeozoneSearchParams,
  CreateGeozonePayload,
  UpdateGeozonePayload,
  SecurityStats,
  SecurityStatsQuery,
  LockedAccountsResponse,
  ClearIpBlocksResult,
  FailedLoginInfo,
  OrganizationRow,
  OrganizationQuery,
  OrganizationStatus,
  ExpiringOfferItem,
  AutoFeaturingResult,
  AdminPendingOrder,
  AddLoyaltyPointsPayload,
  AnomalyAlert,
  CreateDriverPayload,
  CreateDriverResponse,
  DriverRow,
  LiveDriver,
  DriverDetail,
  DriverOrderRow,
  DriverOrdersQuery,
  SocialPostClaimView,
  SocialPostQueue,
  SocialPostKindValue,
  SocialPostRefusalReasonValue,
  SocialPostStatusValue,
} from '@/types/admin';

const ADMIN = '/admin';
const MOD = '/moderation';

// Health controller uses VERSION_NEUTRAL — it's at /health, NOT /api/v1/health.
// Use NEXT_PUBLIC_WS_URL (always the real backend origin) so this works in both
// direct mode and proxy mode (where NEXT_PUBLIC_API_URL is a relative path /api/v1).
const BACKEND_ROOT = process.env['NEXT_PUBLIC_WS_URL'] ?? 'http://localhost:3000';

export const adminService = {
  // ── Analytics ──────────────────────────────────────────────────────────────

  /**
   * GET /admin/analytics/platform?period=
   * Full platform KPIs: users, establishments, orders, offers, revenue, waste.
   */
  getPlatformAnalytics(period: AnalyticsPeriod = 'week') {
    return apiClient.get<BackendEnvelope<PlatformAnalytics>>(`${ADMIN}/analytics/platform`, {
      params: { period, includeDetails: true },
    });
  },

  /**
   * GET /admin/analytics/audit-stats?days=
   * Aggregated audit statistics: total actions, by type, by admin, daily trend.
   */
  getAuditStats(days = 30) {
    return apiClient.get<BackendEnvelope<AuditStats>>(`${ADMIN}/analytics/audit-stats`, {
      params: { days },
    });
  },

  /**
   * GET /admin/analytics/export/audit-logs?startDate=&endDate=&format=
   * The audit logs of a range, in a JSON envelope: `data.data` is the CSV
   * text for `format: 'csv'` (not a file body, so no blob response type).
   */
  exportAuditLogs(params: AuditLogExportParams) {
    return apiClient.get<BackendEnvelope<AuditLogExport>>(`${ADMIN}/analytics/export/audit-logs`, {
      params,
    });
  },

  /**
   * GET /admin/analytics/recent-activity?hours=&limit=
   * Recent admin actions for the activity feed.
   */
  getRecentActivity(hours = 24, limit = 20) {
    return apiClient.get<BackendEnvelope<RecentActivityResponse>>(
      `${ADMIN}/analytics/recent-activity`,
      { params: { hours, limit } },
    );
  },

  /**
   * GET /admin/analytics/audit-logs?page=&limit=&action=&targetType=...
   * Paginated admin audit log with optional filtering.
   */
  getAuditLogs(params: AuditLogSearchParams = {}) {
    return apiClient.get<BackendEnvelope<AuditLogResponse>>(`${ADMIN}/analytics/audit-logs`, {
      params,
    });
  },

  // ── User Management ────────────────────────────────────────────────────────

  /**
   * GET /admin/users/search?search=&role=&status=&page=&limit=
   * Searchable, filterable, paginated user list.
   */
  searchUsers(params: UserSearchParams = {}) {
    return apiClient.get<BackendEnvelope<AdminUserListResponse>>(`${ADMIN}/users/search`, {
      params: { limit: 20, ...params },
    });
  },

  /**
   * GET /admin/users/:userId
   * Full user detail by ID.
   */
  getUserById(userId: string) {
    return apiClient.get<BackendEnvelope<AdminUser>>(`${ADMIN}/users/${userId}`);
  },

  /**
   * PATCH /admin/users/:userId/status
   * Change user status (suspend, activate, block).
   */
  updateUserStatus(userId: string, payload: UpdateUserStatusPayload) {
    return apiClient.patch<BackendEnvelope<AdminUser>>(`${ADMIN}/users/${userId}/status`, payload);
  },

  /**
   * POST /admin/users/bulk-action
   * Apply status change to multiple users at once.
   */
  bulkUserAction(payload: BulkUserActionPayload) {
    return apiClient.post<BackendEnvelope<{ affected: number }>>(
      `${ADMIN}/users/bulk-action`,
      payload,
    );
  },

  /**
   * GET /admin/users/overview
   * Aggregate counts: total, active, suspended, pending, by role.
   */
  getUserOverview() {
    return apiClient.get<BackendEnvelope<UserOverview>>(`${ADMIN}/users/overview`);
  },

  /**
   * GET /admin/users/:userId/activity?days=
   * Full activity timeline for a single user.
   */
  getUserActivity(userId: string, days = 30) {
    return apiClient.get<BackendEnvelope<UserActivityData>>(`${ADMIN}/users/${userId}/activity`, {
      params: { days },
    });
  },

  /**
   * DELETE /admin/users/:userId?reason=&hard=
   * Soft-delete (default) or hard-delete a user.
   */
  deleteUser(userId: string, reason: string, hard = false) {
    return apiClient.delete<BackendEnvelope<{ success: boolean }>>(`${ADMIN}/users/${userId}`, {
      params: { reason, ...(hard ? { hard: true } : {}) },
    });
  },

  // ── Establishment Management ───────────────────────────────────────────────

  /**
   * GET /admin/establishments/overview
   * Overview counts: total, pending, active, suspended, rejected.
   */
  getEstablishmentOverview() {
    return apiClient.get<BackendEnvelope<AdminEstablishmentOverview>>(
      `${ADMIN}/establishments/overview`,
    );
  },

  /**
   * GET /admin/establishments/pending-approvals?limit=
   * Establishments awaiting approval (priority queue).
   */
  getPendingApprovals(limit = 50) {
    return apiClient.get<BackendEnvelope<AdminEstablishment[]>>(
      `${ADMIN}/establishments/pending-approvals`,
      { params: { limit } },
    );
  },

  /**
   * GET /admin/establishments/search?search=&status=&type=&page=&limit=
   * Searchable, filterable, paginated establishment list.
   */
  searchEstablishments(params: EstablishmentSearchParams = {}) {
    return apiClient.get<BackendEnvelope<AdminEstablishmentListResponse>>(
      `${ADMIN}/establishments/search`,
      { params: { limit: 20, ...params } },
    );
  },

  /**
   * GET /admin/establishments/:id
   * Full establishment detail by ID.
   */
  getEstablishmentById(id: string) {
    return apiClient.get<BackendEnvelope<AdminEstablishmentDetail>>(
      `${ADMIN}/establishments/${id}`,
    );
  },

  /**
   * GET /admin/establishments/:id/stats?startDate=&endDate=&includeDetails=
   * Performance stats for a single establishment.
   */
  getEstablishmentStats(
    id: string,
    params: { startDate?: string; endDate?: string; includeDetails?: boolean } = {},
  ) {
    return apiClient.get<BackendEnvelope<EstablishmentStats>>(
      `${ADMIN}/establishments/${id}/stats`,
      { params },
    );
  },

  /**
   * GET /admin/establishments/:id/activity?days=
   * Audit log entries for a single establishment.
   */
  getEstablishmentActivity(id: string, days = 30) {
    return apiClient.get<BackendEnvelope<AuditLogItem[]>>(
      `${ADMIN}/establishments/${id}/activity`,
      { params: { days } },
    );
  },

  /**
   * POST /admin/establishments/:id/verify-documents
   * Manually mark documents as verified.
   */
  verifyEstablishmentDocuments(id: string) {
    return apiClient.post<BackendEnvelope<AdminEstablishment>>(
      `${ADMIN}/establishments/${id}/verify-documents`,
    );
  },

  /**
   * POST /admin/establishments/:id/approve
   * Approve or reject an establishment application.
   */
  approveEstablishment(id: string, payload: ApproveEstablishmentPayload) {
    return apiClient.post<BackendEnvelope<AdminEstablishment>>(
      `${ADMIN}/establishments/${id}/approve`,
      payload,
    );
  },

  /**
   * PATCH /admin/establishments/:id/status
   * Update establishment status (suspend, reactivate, etc.).
   */
  updateEstablishmentStatus(id: string, payload: UpdateEstablishmentStatusPayload) {
    return apiClient.patch<BackendEnvelope<AdminEstablishment>>(
      `${ADMIN}/establishments/${id}/status`,
      payload,
    );
  },

  /**
   * PATCH /admin/establishments/:id/trial
   * Extend the free trial. Auto-reactivates suspended merchants.
   */
  extendEstablishmentTrial(id: string, payload: ExtendTrialPayload) {
    return apiClient.patch<BackendEnvelope<AdminEstablishment>>(
      `${ADMIN}/establishments/${id}/trial`,
      payload,
    );
  },

  /**
   * PATCH /admin/establishments/:id/subscription/mark-as-paid
   * Bypass the trial-expiry scan and mark the merchant as paid.
   */
  markEstablishmentAsPaid(id: string, payload: MarkAsPaidPayload) {
    return apiClient.patch<BackendEnvelope<AdminEstablishment>>(
      `${ADMIN}/establishments/${id}/subscription/mark-as-paid`,
      payload,
    );
  },

  /**
   * DELETE /admin/establishments/:id/publishing-stop
   * Lets the shop publish again today, after an administrator's cancel stopped it.
   */
  liftPublishingStop(id: string) {
    return apiClient.delete<BackendEnvelope<PublishingStopLift>>(
      `${ADMIN}/establishments/${id}/publishing-stop`,
    );
  },

  // ── Moderation ─────────────────────────────────────────────────────────────

  /**
   * GET /moderation/reports/dashboard/stats
   * Counts by status and priority for the moderation overview cards.
   */
  getModerationStats() {
    return apiClient.get<BackendEnvelope<ModerationDashboardStats>>(
      `${MOD}/reports/dashboard/stats`,
    );
  },

  /**
   * GET /moderation/reports?type=&status=&priority=&page=&limit=
   * Paginated report queue. Note: pagination info returned in response.data.pagination
   * (not in meta — backend limitation tracked for future fix).
   */
  getReports(params: ReportSearchParams = {}) {
    return apiClient.get<BackendEnvelope<ModerationReport[]>>(`${MOD}/reports`, {
      params: { limit: 20, page: 1, ...params },
    });
  },

  /**
   * GET /moderation/reports/:id
   * Full report detail.
   */
  getReportById(id: string) {
    return apiClient.get<BackendEnvelope<ModerationReport>>(`${MOD}/reports/${id}`);
  },

  /**
   * PATCH /moderation/reports/:id
   * Update report status, priority, or resolution notes.
   */
  updateReport(id: string, payload: UpdateReportPayload) {
    return apiClient.patch<BackendEnvelope<ModerationReport>>(`${MOD}/reports/${id}`, payload);
  },

  /**
   * POST /moderation/reports/:id/assign
   * Assign report to a moderator.
   */
  assignReport(id: string, moderatorId: string) {
    return apiClient.post<BackendEnvelope<ModerationReport>>(`${MOD}/reports/${id}/assign`, {
      moderatorId,
    });
  },

  /**
   * POST /moderation/actions
   * Create a moderation action (warn, suspend, ban, etc.) against a user.
   */
  createModerationAction(payload: CreateModerationActionPayload) {
    return apiClient.post<BackendEnvelope<{ _id: string; actionType: string }>>(
      `${MOD}/actions`,
      payload,
    );
  },

  // ── System Config ──────────────────────────────────────────────────────────

  /**
   * GET /admin/config
   * Current active system configuration.
   */
  getSystemConfig() {
    return apiClient.get<BackendEnvelope<SystemConfig>>(`${ADMIN}/config`);
  },

  /**
   * PUT /admin/config
   * Update system config — creates a new version.
   */
  updateSystemConfig(payload: UpdateSystemConfigPayload) {
    return apiClient.put<BackendEnvelope<SystemConfig>>(`${ADMIN}/config`, payload);
  },

  /**
   * GET /admin/config/history?limit=
   * All previous config versions.
   */
  getConfigHistory(limit = 10) {
    return apiClient.get<BackendEnvelope<SystemConfig[]>>(`${ADMIN}/config/history`, {
      params: { limit },
    });
  },

  /**
   * POST /admin/config/rollback/:version
   * Rollback to a previous config version.
   */
  rollbackConfig(version: string) {
    return apiClient.post<BackendEnvelope<SystemConfig>>(`${ADMIN}/config/rollback/${version}`);
  },

  /**
   * GET /admin/config/export?version=
   * Download config as JSON blob.
   */
  exportConfig(version?: string) {
    return apiClient.get<Blob>(`${ADMIN}/config/export`, {
      params: version ? { version } : {},
      responseType: 'blob',
    });
  },

  /**
   * POST /admin/config/validate-import
   * Validate a config JSON without applying it.
   */
  validateConfigImport(data: Record<string, unknown>) {
    return apiClient.post<BackendEnvelope<{ valid: boolean; errors?: string[] }>>(
      `${ADMIN}/config/validate-import`,
      data,
    );
  },

  /**
   * POST /admin/config/import
   * Import and apply a config JSON.
   */
  importConfig(data: Record<string, unknown>) {
    return apiClient.post<BackendEnvelope<SystemConfig>>(`${ADMIN}/config/import`, data);
  },

  // ── Health ─────────────────────────────────────────────────────────────────

  /**
   * GET /health — Terminus full health check (DB, Redis, memory).
   * Uses absolute URL (VERSION_NEUTRAL — not under /api/v1).
   * validateStatus accepts 503: Terminus returns 503 when any check fails but the body
   * still contains the full health result; we extract it in useHealth().
   */
  getHealth() {
    // validateStatus: always resolve so 503 (degraded) doesn't throw.
    // Response is BackendEnvelope<HealthCheckResult> on 200, or the raw
    // GlobalExceptionFilter shape { statusCode, message: HealthCheckResult } on 503.
    // The hook (useHealth) handles both cases.
    return apiClient.get<BackendEnvelope<HealthCheckResult>>(`${BACKEND_ROOT}/health`, {
      validateStatus: () => true,
    });
  },

  /** GET /health/liveness — uptime, environment, timestamp. */
  getLiveness() {
    return apiClient.get<BackendEnvelope<LivenessResult>>(`${BACKEND_ROOT}/health/liveness`);
  },

  // ── Real-Time Analytics ────────────────────────────────────────────────────

  /**
   * GET /analytics/real-time
   * Live platform counters: active users, orders in last hour, revenue, etc.
   */
  getRealTimeMetrics() {
    return apiClient.get<BackendEnvelope<RealTimeMetrics>>('/analytics/real-time');
  },

  // ── Offer Management ───────────────────────────────────────────────────────

  /** GET /admin/offers/:id — single offer detail. */
  getOfferById(id: string) {
    return apiClient.get<BackendEnvelope<AdminOfferItem>>(`${ADMIN}/offers/${id}`);
  },

  /** GET /admin/offers/stats — platform-wide offer aggregates. */
  getOfferStats() {
    return apiClient.get<BackendEnvelope<AdminOfferStats>>(`${ADMIN}/offers/stats`);
  },

  /** GET /admin/offers — all offers with filters. */
  listAdminOffers(params: AdminOfferQuery = {}) {
    return apiClient.get<BackendEnvelope<AdminOfferItem[]>>(`${ADMIN}/offers`, { params });
  },

  /** GET /admin/offers/low-pickup-rate?threshold=&page=&limit= */
  getLowPickupOffers(threshold = 0.2, page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminLowPickupItem[]>>(`${ADMIN}/offers/low-pickup-rate`, {
      params: { threshold, page, limit },
    });
  },

  /** GET /admin/offers/price-violations?minDiscount=&page=&limit= */
  getPriceViolations(minDiscount = 30, page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminPriceViolationItem[]>>(
      `${ADMIN}/offers/price-violations`,
      { params: { minDiscount, page, limit } },
    );
  },

  /** GET /admin/offers/deleted?page=&limit= */
  getDeletedOffers(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminDeletedOfferItem[]>>(`${ADMIN}/offers/deleted`, {
      params: { page, limit },
    });
  },

  /** POST /admin/offers/bulk-action */
  bulkOfferAction(payload: BulkOfferActionPayload) {
    return apiClient.post<BackendEnvelope<BulkOfferActionResult>>(
      `${ADMIN}/offers/bulk-action`,
      payload,
    );
  },

  /** POST /admin/offers/:id/restore */
  restoreOffer(id: string) {
    return apiClient.post<BackendEnvelope<AdminDeletedOfferItem>>(`${ADMIN}/offers/${id}/restore`);
  },

  /**
   * GET /admin/offers/export?format=csv|json
   * Download offers as CSV or JSON blob.
   */
  exportOffers(format: 'csv' | 'json' = 'csv') {
    return apiClient.get<Blob>(`${ADMIN}/offers/export`, {
      params: { format },
      responseType: 'blob',
    });
  },

  // ── Order Management ───────────────────────────────────────────────────────

  listOrders(params: AdminOrderQuery = {}) {
    return apiClient.get<BackendEnvelope<AdminOrderItem[]>>(`${ADMIN}/orders`, {
      params: { limit: 20, ...params },
    });
  },

  getOrderStats() {
    return apiClient.get<BackendEnvelope<AdminOrderStats>>(`${ADMIN}/orders/stats`);
  },

  getOrderDetail(orderId: string) {
    return apiClient.get<BackendEnvelope<AdminOrderDetail>>(`${ADMIN}/orders/${orderId}`);
  },

  cancelOrder(orderId: string, payload: AdminCancelOrderPayload) {
    return apiClient.post<BackendEnvelope<AdminOrderDetail>>(
      `${ADMIN}/orders/${orderId}/cancel`,
      payload,
    );
  },

  refundOrder(orderId: string, payload: AdminRefundOrderPayload) {
    return apiClient.post<BackendEnvelope<AdminOrderDetail>>(
      `${ADMIN}/orders/${orderId}/refund`,
      payload,
    );
  },

  // ── Payment Management ──────────────────────────────────────────────────────

  getPaymentStats() {
    return apiClient.get<BackendEnvelope<AdminPaymentStats>>(`${ADMIN}/payments/stats`);
  },

  getPayoutSummaries(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminPayoutSummary[]>>(`${ADMIN}/payments/payouts`, {
      params: { page, limit },
    });
  },

  getNotificationStats() {
    return apiClient.get<BackendEnvelope<AdminNotificationStats>>(`${ADMIN}/notifications/stats`);
  },

  sendBroadcast(payload: AdminBroadcastPayload) {
    return apiClient.post<BackendEnvelope<AdminBroadcastResult>>(
      `${ADMIN}/notifications/broadcast`,
      payload,
    );
  },

  // ── Leaderboard Management ─────────────────────────────────────────────────

  getLeaderboardStats() {
    return apiClient.get<BackendEnvelope<AdminLeaderboardStats>>(`${ADMIN}/leaderboards/stats`);
  },

  getTopUsers(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminLeaderboardEntry[]>>(
      `${ADMIN}/leaderboards/top-users`,
      {
        params: { page, limit },
      },
    );
  },

  getTopMerchants(limit = 3) {
    return apiClient.get<BackendEnvelope<AdminTopMerchant[]>>(
      `${ADMIN}/leaderboards/top-merchants`,
      { params: { limit } },
    );
  },

  //── Driver Management ──────────────────────────────────────────────────────

  /**
   * POST /admin/drivers
   * Create a driver account. Returns driver, driverProfile, and a one-time temporaryPassword.
   */
  createDriver(payload: CreateDriverPayload) {
    return apiClient.post<BackendEnvelope<CreateDriverResponse>>(`${ADMIN}/drivers`, payload);
  },

  /**
   * GET /admin/drivers
   * Every driver with profile, live availability and lifetime delivery stats.
   */
  getDrivers() {
    return apiClient.get<BackendEnvelope<DriverRow[]>>(`${ADMIN}/drivers`);
  },

  /**
   * GET /admin/drivers/live
   * Positions and current activity only - no lifetime stats, so it is cheap
   * enough for the dispatch map to poll.
   */
  getLiveFleet() {
    return apiClient.get<BackendEnvelope<LiveDriver[]>>(`${ADMIN}/drivers/live`);
  },

  /**
   * GET /admin/drivers/:id
   * Full dossier — profile, position, stats, earnings buckets, release trail.
   */
  getDriverDetail(driverId: string) {
    return apiClient.get<BackendEnvelope<DriverDetail>>(`${ADMIN}/drivers/${driverId}`);
  },

  /**
   * GET /admin/drivers/:id/orders
   * Paginated history of every order the driver has held. `meta` carries total.
   */
  getDriverOrders(driverId: string, params: DriverOrdersQuery = {}) {
    return apiClient.get<BackendEnvelope<DriverOrderRow[]>>(`${ADMIN}/drivers/${driverId}/orders`, {
      params,
    });
  },

  // ── Driver cash ────────────────────────────────────────────────────────────

  /** GET /admin/driver-cash/reconciliation - expected vs collected vs handed over vs outstanding. */
  getDriverCashReconciliation(params: DriverCashQuery = {}) {
    return apiClient.get<BackendEnvelope<DriverCashReconciliation>>(
      `${ADMIN}/driver-cash/reconciliation`,
      { params },
    );
  },

  /** POST /admin/driver-cash/drivers/:id/float - issue or return TFTW working cash. */
  moveDriverFloat(
    driverId: string,
    body: { type: 'ISSUED' | 'RETURNED'; amount: number; reason?: string },
  ) {
    return apiClient.post<BackendEnvelope<{ float: number }>>(
      `${ADMIN}/driver-cash/drivers/${driverId}/float`,
      body,
    );
  },

  /**
   * POST /admin/driver-cash/drivers/:id/handovers - one counted handover.
   * `amount > 0` the driver handed cash to TFTW; `< 0` TFTW paid the driver.
   */
  recordDriverHandover(driverId: string, body: { amount: number; notes?: string }) {
    return apiClient.post<BackendEnvelope<{ batchId: string; unallocated: number }>>(
      `${ADMIN}/driver-cash/drivers/${driverId}/handovers`,
      body,
    );
  },

  /** PATCH /admin/driver-cash/orders/:id/recovery - decide a pending failed delivery. */
  resolveDeliveryRecovery(orderId: string, recovery: 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE') {
    return apiClient.patch<BackendEnvelope<{ orderId: string; recovery: string }>>(
      `${ADMIN}/driver-cash/orders/${orderId}/recovery`,
      { recovery },
    );
  },

  // ── Driver reports ─────────────────────────────────────────────────────────

  /** GET /admin/driver-reports - reports and failed deliveries, newest first; `meta` paginates. */
  getDriverReports(params: DriverReportQuery = {}) {
    return apiClient.get<BackendEnvelope<DriverReportListItem[]>>(`${ADMIN}/driver-reports`, {
      params,
    });
  },

  /** GET /admin/driver-reports/:id - the report with its order, people, store, pin and trail. */
  getDriverReport(reportId: string) {
    return apiClient.get<BackendEnvelope<DriverReportDetail>>(
      `${ADMIN}/driver-reports/${reportId}`,
    );
  },

  /** PATCH /admin/driver-reports/:id - mark reviewed, with an optional note. */
  reviewDriverReport(reportId: string, adminNote?: string) {
    return apiClient.patch<BackendEnvelope<DriverReport>>(`${ADMIN}/driver-reports/${reportId}`, {
      reviewStatus: 'REVIEWED',
      ...(adminNote ? { adminNote } : {}),
    });
  },

  // ── Team Management ─────────────────────────────────────────────────────────

  getTeamMembers(params: TeamSearchParams = {}) {
    return apiClient.get<BackendEnvelope<TeamMemberRow[]>>(`${ADMIN}/team`, { params });
  },

  getTeamMember(id: string) {
    return apiClient.get<BackendEnvelope<TeamMemberRow>>(`${ADMIN}/team/${id}`);
  },

  getAvailablePermissions() {
    return apiClient.get<BackendEnvelope<AdminPermission[]>>(`${ADMIN}/team/permissions`);
  },

  inviteTeamMember(payload: InviteTeamMemberPayload) {
    return apiClient.post<BackendEnvelope<{ member: TeamMemberRow; temporaryPassword: string }>>(
      `${ADMIN}/team/invite`,
      payload,
    );
  },

  updateTeamMemberRole(id: string, payload: UpdateTeamMemberRolePayload) {
    return apiClient.patch<BackendEnvelope<TeamMemberRow>>(`${ADMIN}/team/${id}/role`, payload);
  },

  updateTeamMemberPermissions(id: string, payload: UpdateTeamMemberPermissionsPayload) {
    return apiClient.patch<BackendEnvelope<TeamMemberRow>>(
      `${ADMIN}/team/${id}/permissions`,
      payload,
    );
  },

  removeTeamMember(id: string) {
    return apiClient.delete<BackendEnvelope<void>>(`${ADMIN}/team/${id}`);
  },

  // ── Support Tickets ─────────────────────────────────────────────────────────

  getTickets(params: TicketSearchParams = {}) {
    return apiClient.get<BackendEnvelope<SupportTicketRow[]>>(`${ADMIN}/support-tickets`, {
      params,
    });
  },

  getTicketStats() {
    return apiClient.get<BackendEnvelope<TicketStats>>(`${ADMIN}/support-tickets/stats`);
  },

  getTicket(id: string) {
    return apiClient.get<BackendEnvelope<SupportTicketRow>>(`${ADMIN}/support-tickets/${id}`);
  },

  updateTicketStatus(id: string, payload: UpdateTicketStatusPayload) {
    return apiClient.patch<BackendEnvelope<SupportTicketRow>>(
      `${ADMIN}/support-tickets/${id}/status`,
      payload,
    );
  },

  assignTicket(id: string, payload: AssignTicketPayload) {
    return apiClient.patch<BackendEnvelope<SupportTicketRow>>(
      `${ADMIN}/support-tickets/${id}/assign`,
      payload,
    );
  },

  updateTicketPriority(id: string, payload: UpdateTicketPriorityPayload) {
    return apiClient.patch<BackendEnvelope<SupportTicketRow>>(
      `${ADMIN}/support-tickets/${id}/priority`,
      payload,
    );
  },

  replyToTicket(id: string, payload: ReplyToTicketPayload) {
    return apiClient.post<BackendEnvelope<SupportTicketRow>>(
      `${ADMIN}/support-tickets/${id}/reply`,
      payload,
    );
  },

  // ── Announcements ───────────────────────────────────────────────────────────

  getAnnouncements(params: AnnouncementSearchParams = {}) {
    return apiClient.get<BackendEnvelope<AnnouncementRow[]>>(`${ADMIN}/announcements`, { params });
  },

  getAnnouncement(id: string) {
    return apiClient.get<BackendEnvelope<AnnouncementRow>>(`${ADMIN}/announcements/${id}`);
  },

  createAnnouncement(payload: CreateAnnouncementPayload) {
    return apiClient.post<BackendEnvelope<AnnouncementRow>>(`${ADMIN}/announcements`, payload);
  },

  updateAnnouncement(id: string, payload: UpdateAnnouncementPayload) {
    return apiClient.patch<BackendEnvelope<AnnouncementRow>>(
      `${ADMIN}/announcements/${id}`,
      payload,
    );
  },

  publishAnnouncement(id: string) {
    return apiClient.post<BackendEnvelope<AnnouncementRow>>(`${ADMIN}/announcements/${id}/publish`);
  },

  archiveAnnouncement(id: string) {
    return apiClient.post<BackendEnvelope<AnnouncementRow>>(`${ADMIN}/announcements/${id}/archive`);
  },

  deleteAnnouncement(id: string) {
    return apiClient.delete<BackendEnvelope<void>>(`${ADMIN}/announcements/${id}`);
  },

  // ── Geozones ────────────────────────────────────────────────────────────────

  getGeozones(params: GeozoneSearchParams = {}) {
    return apiClient.get<BackendEnvelope<GeozoneRow[]>>(`${ADMIN}/geozones`, { params });
  },

  getGeozoneStats() {
    return apiClient.get<BackendEnvelope<GeozoneStats>>(`${ADMIN}/geozones/stats`);
  },

  getGeozone(id: string) {
    return apiClient.get<BackendEnvelope<GeozoneRow>>(`${ADMIN}/geozones/${id}`);
  },

  createGeozone(payload: CreateGeozonePayload) {
    return apiClient.post<BackendEnvelope<GeozoneRow>>(`${ADMIN}/geozones`, payload);
  },

  updateGeozone(id: string, payload: UpdateGeozonePayload) {
    return apiClient.patch<BackendEnvelope<GeozoneRow>>(`${ADMIN}/geozones/${id}`, payload);
  },

  deleteGeozone(id: string) {
    return apiClient.delete<BackendEnvelope<void>>(`${ADMIN}/geozones/${id}`);
  },

  // ── Auth Security ──────────────────────────────────────────────────────────

  getSecurityStats(params: SecurityStatsQuery = {}) {
    return apiClient.get<BackendEnvelope<SecurityStats>>('/auth/admin/security-stats', { params });
  },

  getLockedAccounts(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<LockedAccountsResponse>>('/auth/admin/locked-accounts', {
      params: { page, limit },
    });
  },

  unlockAccount(userId: string, reason?: string) {
    return apiClient.post<BackendEnvelope<{ success: boolean; message: string }>>(
      `/auth/admin/unlock-account/${userId}`,
      ...(reason ? [{ reason }] : [{}]),
    );
  },

  clearIpBlocks() {
    return apiClient.post<BackendEnvelope<ClearIpBlocksResult>>('/auth/admin/clear-ip-blocks');
  },

  getFailedLoginAttempts(userId: string) {
    return apiClient.get<BackendEnvelope<FailedLoginInfo>>(
      `/auth/admin/failed-login-attempts/${userId}`,
    );
  },

  // ── Organization Management ────────────────────────────────────────────────

  getOrganizations(params: OrganizationQuery = {}) {
    return apiClient.get<BackendEnvelope<OrganizationRow[]>>('/organizations', { params });
  },

  getOrganization(id: string) {
    return apiClient.get<BackendEnvelope<OrganizationRow>>(`/organizations/${id}`);
  },

  updateOrganizationStatus(id: string, status: OrganizationStatus) {
    return apiClient.patch<BackendEnvelope<OrganizationRow>>(`/organizations/${id}/status`, {
      status,
    });
  },

  // ── Offer Operations (additional) ──────────────────────────────────────────

  getExpiringOffers(hours = 24) {
    return apiClient.get<BackendEnvelope<{ data: ExpiringOfferItem[]; total: number }>>(
      '/offers/expiring',
      { params: { hours } },
    );
  },

  triggerAutoFeaturing() {
    return apiClient.post<BackendEnvelope<AutoFeaturingResult>>(
      '/offers/admin/trigger-auto-featuring',
    );
  },

  reserveOfferQuantity(id: string, quantity: number) {
    return apiClient.patch<BackendEnvelope<unknown>>(`/offers/${id}/reserve`, { quantity });
  },

  cancelOfferReservation(id: string, quantity: number) {
    return apiClient.patch<BackendEnvelope<unknown>>(`/offers/${id}/cancel-reservation`, {
      quantity,
    });
  },

  updateExpiredOffers() {
    return apiClient.put<BackendEnvelope<void>>('/offers/update-expired');
  },

  // ── Order Operations (additional) ──────────────────────────────────────────

  getPendingOrders(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminPendingOrder[]>>('/orders/admin/pending', {
      params: { page, limit },
    });
  },

  deleteOrder(id: string) {
    return apiClient.delete<BackendEnvelope<unknown>>(`/orders/${id}`);
  },

  updateExpiredOrders() {
    return apiClient.post<BackendEnvelope<{ updatedCount: number }>>('/orders/update-expired');
  },

  // ── Loyalty (admin add points) ─────────────────────────────────────────────

  addLoyaltyPoints(userId: string, payload: AddLoyaltyPointsPayload) {
    return apiClient.post<BackendEnvelope<unknown>>(`/loyalty/points/add/${userId}`, payload);
  },

  // ── Anomaly Detection ─────────────────────────────────────────────────────

  getAnomalies() {
    return apiClient.get<BackendEnvelope<AnomalyAlert[]>>(`${ADMIN}/analytics/anomalies`);
  },

  // ── Commission ─────────────────────────────────────────────────────────────

  // ── Review moderation ──────────────────────────────────────────────────────

  /**
   * GET /reviews/moderation/pending — oldest first, which is the order a queue
   * should be worked. The backend sorts it that way deliberately.
   */
  getPendingReviews(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminReviewRow[]>>('/reviews/moderation/pending', {
      params: { page, limit },
    });
  },

  /** GET /reviews/moderation/flagged — newest first; a fresh flag is the urgent one. */
  getFlaggedReviews(page = 1, limit = 20) {
    return apiClient.get<BackendEnvelope<AdminReviewRow[]>>('/reviews/moderation/flagged', {
      params: { page, limit },
    });
  },

  /** PATCH /reviews/:id/moderate */
  moderateReview(reviewId: string, payload: ModerateReviewPayload) {
    return apiClient.patch<BackendEnvelope<AdminReviewRow>>(
      `/reviews/${reviewId}/moderate`,
      payload,
    );
  },

  /** GET /social-posts/moderation - pending oldest first, decided newest first. */
  getSocialPosts(status: SocialPostStatusValue, page: number, limit: number) {
    return apiClient.get<BackendEnvelope<SocialPostQueue>>('/social-posts/moderation', {
      params: { status, page, limit },
    });
  },

  /** POST /social-posts/moderation/:id/approve - the points are added with the decision. */
  approveSocialPost(claimId: string, kind: SocialPostKindValue) {
    return apiClient.post<BackendEnvelope<SocialPostClaimView>>(
      `/social-posts/moderation/${claimId}/approve`,
      { kind },
    );
  },

  /** POST /social-posts/moderation/:id/refuse - the customer can send another link. */
  refuseSocialPost(claimId: string, reason: SocialPostRefusalReasonValue) {
    return apiClient.post<BackendEnvelope<SocialPostClaimView>>(
      `/social-posts/moderation/${claimId}/refuse`,
      { reason },
    );
  },

  /** GET /admin/commission/summary — platform totals + reconciliation identity. */
  getCommissionSummary() {
    return apiClient.get<BackendEnvelope<CommissionSummary>>(`${ADMIN}/commission/summary`);
  },

  /** GET /admin/commission/merchants — per-merchant balances, filterable. */
  getCommissionMerchants(params: CommissionQuery) {
    return apiClient.get<BackendEnvelope<CommissionMerchantRow[]>>(
      `${ADMIN}/commission/merchants`,
      { params },
    );
  },

  /** GET /admin/commission/cities — distinct cities for the filter control. */
  getCommissionCities() {
    return apiClient.get<BackendEnvelope<string[]>>(`${ADMIN}/commission/cities`);
  },

  /** GET /admin/commission/merchants/:id/ledger — full movement history. */
  getCommissionLedger(establishmentId: string, page = 1, limit = 50) {
    return apiClient.get<
      BackendEnvelope<{
        rows: CommissionLedgerRow[];
        establishmentName: string;
        commissionDue: number;
        commissionCollecting: number;
        commissionWaiting: number;
      }>
    >(`${ADMIN}/commission/merchants/${establishmentId}/ledger`, { params: { page, limit } });
  },
};
