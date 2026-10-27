import { PointReasonCode, SocialPostKind } from '@foodwaste/shared';

/**
 * Points for an approved social post about a saved bag (owner, 2026-10-26):
 * a video 30, a photo post 15. One award per order, whatever the kind.
 *
 * The apps read these from `GET /social-posts/me` rather than keep their own
 * copy, so changing them here (or making them an admin setting later) needs
 * no app release.
 */
export const SOCIAL_POST_POINTS: Readonly<Record<SocialPostKind, number>> = Object.freeze({
  [SocialPostKind.VIDEO]: 30,
  [SocialPostKind.PHOTO]: 15,
});

/** The points row each kind writes. */
export const SOCIAL_POST_REASON_CODES: Readonly<Record<SocialPostKind, PointReasonCode>> =
  Object.freeze({
    [SocialPostKind.VIDEO]: PointReasonCode.SOCIAL_VIDEO,
    [SocialPostKind.PHOTO]: PointReasonCode.SOCIAL_PHOTO,
  });

/** The English text kept on the row, for app versions that do not know the codes. */
export const SOCIAL_POST_REASON_TEXT: Readonly<Record<SocialPostKind, string>> = Object.freeze({
  [SocialPostKind.VIDEO]: 'Video post approved',
  [SocialPostKind.PHOTO]: 'Photo post approved',
});
