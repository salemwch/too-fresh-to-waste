/**
 * The whole-star bar a rating counts in. Ratings are whole stars since
 * structured reviews, but the old DTO accepted halves (4.5), and stored
 * reviews keep them. A breakdown keyed by the raw value gave `4.5` a key no
 * bar reads, so the review vanished from the bars while still counting in the
 * total. Half up: 4.5 counts as 5, 4.4 as 4. Stored ratings are not changed.
 *
 * `$round` is not used in the aggregation form: MongoDB rounds half to even
 * (4.5 to 4), which would disagree with this function.
 */
export function wholeStar(rating: number): number {
  return Math.floor(rating + 0.5);
}

/** `wholeStar` as an aggregation expression over `path` (default `$overallRating`). */
export function wholeStarExpression(path = '$overallRating'): Record<string, unknown> {
  return { $floor: { $add: [path, 0.5] } };
}
