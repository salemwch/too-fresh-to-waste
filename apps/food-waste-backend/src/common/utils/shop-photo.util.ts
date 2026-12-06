/**
 * A shop's own first photo, read inside an aggregation (DESIGN.md §13.18,
 * owner 2026-12-06): an offer card shows the offer's photo, else this one,
 * else the cover the apps draw from the shop's type and name
 * (`offerVisual` in `packages/shared`).
 *
 * The first entry only, as `firstImageOf` reads it on the clients: a later
 * photo is not promoted over an empty first one. The result is the first
 * entry when it is a string with something other than spaces in it, and
 * the field is left out otherwise (`$$REMOVE`), so a response never carries
 * an empty or non-string `image`. Never the owner's profile picture: that
 * stays in `profileImage`.
 *
 * The nested `$cond` keeps `$trim` off a value that is not a string, which
 * it would refuse.
 *
 * @param imagesPath the `images` array as an expression path, e.g.
 *   `'$images'` at the shop's root or `'$establishment.images'` after a join.
 */
export function firstShopPhoto(imagesPath: string): Record<string, unknown> {
  return {
    $let: {
      vars: { first: { $arrayElemAt: [imagesPath, 0] } },
      in: {
        $cond: [
          { $eq: [{ $type: '$$first' }, 'string'] },
          {
            $cond: [
              { $gt: [{ $strLenCP: { $trim: { input: '$$first' } } }, 0] },
              '$$first',
              '$$REMOVE',
            ],
          },
          '$$REMOVE',
        ],
      },
    },
  };
}
