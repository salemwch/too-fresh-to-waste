/**
 * Order issue reports (`.claude/work/order-issue-reports.md`): what a consumer
 * can report about one of their orders. Mirrors the backend `OrderIssue`
 * schema, which is the source of truth.
 */
export enum OrderIssueReason {
  /** The shop was closed, refused the bag, or had nothing ready. */
  SHOP_CLOSED = 'shop_closed',
  /** The bag was much smaller or very different from the offer. */
  NOT_AS_DESCRIBED = 'not_as_described',
  /** Someone else's order, or items missing. */
  WRONG_OR_MISSING_ITEMS = 'wrong_or_missing_items',
  /** Spoiled or unsafe food, a foreign object, an allergen problem. */
  FOOD_SAFETY = 'food_safety',
  OTHER = 'other',
}

/** Where the support team has got to with a report. */
export enum OrderIssueStatus {
  OPEN = 'open',
  IN_REVIEW = 'in_review',
  RESOLVED = 'resolved',
  REJECTED = 'rejected',
}
