import { WEIGHT_IN_TEXT } from '../constants/sustainability.constants';

/**
 * An aggregation expression: the kg written in the string field `input`
 * ("1,5 kg", "6 x 80 g", "2 kilos"), or null when it names no weight. Same
 * reading as `WEIGHT_ESTIMATION_RULES.parseWeightFromText`; the pattern and
 * its captures are documented on `WEIGHT_IN_TEXT`.
 */
export function weightInTextKg(input: string): Record<string, unknown> {
  return {
    $let: {
      vars: {
        found: {
          $regexFind: { input, regex: WEIGHT_IN_TEXT.source, options: 'i' },
        },
      },
      in: {
        $cond: {
          if: { $eq: ['$$found', null] },
          then: null,
          else: {
            $let: {
              vars: {
                // An unmatched group is null in `captures`: no pack count is one.
                count: { $toDouble: { $ifNull: [{ $arrayElemAt: ['$$found.captures', 0] }, 1] } },
                value: {
                  $toDouble: {
                    $replaceAll: {
                      input: { $arrayElemAt: ['$$found.captures', 1] },
                      find: ',',
                      replacement: '.',
                    },
                  },
                },
                unit: { $toLower: { $arrayElemAt: ['$$found.captures', 2] } },
              },
              in: {
                $multiply: [
                  '$$count',
                  {
                    $cond: {
                      if: { $eq: [{ $substrCP: ['$$unit', 0, 1] }, 'g'] },
                      then: { $divide: ['$$value', 1000] },
                      else: '$$value',
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  };
}
