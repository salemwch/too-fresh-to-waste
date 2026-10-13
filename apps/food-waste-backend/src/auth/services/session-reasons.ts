/**
 * Revocation reasons that continue a session rather than end it: a refresh
 * rotates the old token out, and rotation recovery revokes a child the client
 * never received before re-issuing from its parent. Every other reason - a
 * logout, reuse detection, logout from every device, a password reset or a
 * forced password change - ends the session (findLiveSessionIds).
 *
 * In a module of their own so that both TokenService and
 * SessionRevocationService can read them without importing each other.
 */
export const ROTATION_REVOKE_REASON = 'Token rotated during refresh';
export const ORPHANED_REVOKE_REASON = 'Orphaned by rotation recovery';
export const SESSION_CONTINUING_REASONS: readonly string[] = [
  ROTATION_REVOKE_REASON,
  ORPHANED_REVOKE_REASON,
];
