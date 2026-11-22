/**
 * Who a write was made by when no person made it: a scan, a sweep, a task.
 *
 * The id is an ObjectId nobody has, since the fields that name an actor
 * (`AdminAuditLog.adminId`, `ModerationLog.performedBy`) are ObjectIds: a
 * plain `'system'` there throws and the entry is never saved. Lookups of
 * that id find nobody, so rankings of people leave it out.
 */
export const SYSTEM_ACTOR_ID = '000000000000000000000000';

/** The email stored next to `SYSTEM_ACTOR_ID` (audit entries, system events). */
export const SYSTEM_ACTOR_EMAIL = 'system@foodwaste';
