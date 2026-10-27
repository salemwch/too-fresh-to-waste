import { SocialPostKind } from '../enums/social-post.enum';

/** Keyed by the kind's value, so a client's generated `'video' | 'photo'` reads it too. */
const APPROVABLE: Readonly<Record<`${SocialPostKind}`, readonly SocialPostKind[]>> = Object.freeze({
  [SocialPostKind.VIDEO]: Object.freeze([SocialPostKind.VIDEO, SocialPostKind.PHOTO]),
  [SocialPostKind.PHOTO]: Object.freeze([SocialPostKind.PHOTO]),
});

/**
 * What a claim of `claimed` may be approved as. A "video" that turns out to
 * be a photo is paid as a photo rather than refused; a photo is never paid
 * the video's points. The server refuses any other kind
 * (`SOCIAL_POST_KIND_NOT_ALLOWED`) and the moderation dialog offers only these.
 */
export function approvableKinds(claimed: `${SocialPostKind}`): readonly SocialPostKind[] {
  return APPROVABLE[claimed];
}
