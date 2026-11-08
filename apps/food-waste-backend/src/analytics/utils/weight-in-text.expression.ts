import { ARABIC_DIGIT_PAIRS, DECIMAL_MARKS } from '@foodwaste/shared';

import { GRAM_UNIT_INITIALS, WEIGHT_IN_TEXT } from '../constants/sustainability.constants';

/** What `toAsciiNumber` replaces, as `[from, to]` pairs an aggregation can walk. */
const TO_ASCII_NUMBER: string[][] = [
  ...ARABIC_DIGIT_PAIRS.map(([arabic, ascii]) => [arabic, ascii]),
  ...DECIMAL_MARKS.map(mark => [mark, '.']),
];

/** `toAsciiNumber` as an aggregation expression over the string `text`. */
function asciiNumber(text: unknown): Record<string, unknown> {
  return {
    $reduce: {
      input: { $literal: TO_ASCII_NUMBER },
      initialValue: text,
      in: {
        $replaceAll: {
          input: '$$value',
          find: { $arrayElemAt: ['$$this', 0] },
          replacement: { $arrayElemAt: ['$$this', 1] },
        },
      },
    },
  };
}

/**
 * An aggregation expression: the kg written in the string field `input`
 * ("1,5 kg", "6 x 80 g", "2 kilos", "٢ كغ"), or null when it names no weight.
 * Same reading as `WEIGHT_ESTIMATION_RULES.parseWeightFromText`; the pattern
 * and its captures are documented on `WEIGHT_IN_TEXT`.
 */
export function weightInTextKg(input: string): Record<string, unknown> {
  return {
    $let: {
      vars: {
        found: { $regexFind: { input, regex: WEIGHT_IN_TEXT.source, options: 'i' } },
      },
      in: {
        $cond: {
          if: { $eq: ['$$found', null] },
          then: null,
          else: {
            $let: {
              vars: {
                // An unmatched group is null in `captures`: no pack count is one.
                count: {
                  $toDouble: asciiNumber({
                    $ifNull: [{ $arrayElemAt: ['$$found.captures', 0] }, '1'],
                  }),
                },
                figure: { $toDouble: asciiNumber({ $arrayElemAt: ['$$found.captures', 1] }) },
                unit: { $toLower: { $arrayElemAt: ['$$found.captures', 2] } },
              },
              in: {
                $multiply: [
                  '$$count',
                  {
                    $cond: {
                      if: { $in: [{ $substrCP: ['$$unit', 0, 1] }, GRAM_UNIT_INITIALS] },
                      then: { $divide: ['$$figure', 1000] },
                      else: '$$figure',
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
