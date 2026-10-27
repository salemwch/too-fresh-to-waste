/**
 * Social post points: a customer posts a video or a photo of a bag they saved,
 * tags @toofreshtowaste and the shop, and sends the link from the app. An
 * admin or moderator approves it (points added once) or refuses it with a
 * reason (the link box opens again for that bag). See
 * `.claude/work/social-post-points.md`.
 */

/** What the customer posted. One link per bag: a video or a photo, never both. */
export enum SocialPostKind {
  VIDEO = 'video',
  PHOTO = 'photo',
}

export enum SocialPostStatus {
  /** Sent, waiting for an admin or moderator. */
  PENDING = 'pending',
  /** Checked and paid. Terminal. */
  APPROVED = 'approved',
  /** Checked and refused with a reason. Terminal for this link; the bag's box opens again. */
  REFUSED = 'refused',
}

/** Why a link was refused. A closed set, so each reason has its copy in en / fr / ar. */
export enum SocialPostRefusalReason {
  OUR_PAGE_NOT_TAGGED = 'our_page_not_tagged',
  SHOP_NOT_TAGGED = 'shop_not_tagged',
  NOT_PUBLIC = 'not_public',
  NOT_THIS_BAG = 'not_this_bag',
  LINK_ALREADY_USED = 'link_already_used',
  NOT_A_POST = 'not_a_post',
  /**
   * The order was refunded or cancelled while its link waited, so it cannot
   * earn points (approve answers `SOCIAL_POST_ORDER_NOT_ELIGIBLE`). Nothing to
   * fix and send again: the refusal push has no resend sentence.
   */
  ORDER_CANCELLED = 'order_cancelled',
}

/** The platforms a post link may come from: the ones Too Fresh To Waste is on. */
export enum SocialPlatform {
  INSTAGRAM = 'instagram',
  FACEBOOK = 'facebook',
  TIKTOK = 'tiktok',
  YOUTUBE = 'youtube',
  X = 'x',
  LINKEDIN = 'linkedin',
}
